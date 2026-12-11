#!/usr/bin/env bash
#
# Bring up shape A and assert the things the nginx site template exists to get right.
#
# The front door is easy to get 90% right and quietly wrong in the last 10%: the config will
# load, pages will render, and only one of these four will be broken. Each check below maps to
# a directive in render-nginx-site.sh that is there for a reason:
#
#   1. cache        - the stack is actually wired up: origin -> FC -> nginx, and the second
#                     request is served from cache rather than re-fetched
#   2. stream       - `proxy_buffering off` on the dashboard stream. Without it the SSE stream is
#                     buffered and the console dashboard receives nothing, forever. BOTH paths are
#                     checked: an exact-match location on one name leaves the other buffered
#   3. gzip         - `gzip_proxied any`. nginx's default is to NOT compress proxied responses,
#                     and Frontcache serves plaintext (it cannot emit brotli), so without this
#                     nothing on the site is compressed
#   4. headers      - `ignore_invalid_headers off`, and the x-frontcache-* headers surviving
#                     the proxy hop intact
#   5. passthrough  - ORIGIN_PATHS reaching the origin directly, never touching the cache
#   6. big headers  - `proxy_buffer_size` / `proxy_buffers` on `location /`. A traced page of many
#                     includes carries a trace header per fragment, more than nginx's default
#                     one-page buffer holds, and nginx answers 502 ("upstream sent too big header")
#
#   ./smoke-test.sh                 # uses ports 8080/8443, tears down after
#   KEEP=1 ./smoke-test.sh          # leave the stack running to poke at it
#   FC_IMAGE=... ./smoke-test.sh    # test a specific Frontcache image
set -uo pipefail

SELF_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT="fd-smoke"

# Unprivileged ports, so this needs no root and cannot collide with a real front door.
export FD_HTTP_PORT="${FD_HTTP_PORT:-8080}"
export FD_HTTPS_PORT="${FD_HTTPS_PORT:-8443}"
export FC_IMAGE="${FC_IMAGE:-pavlikovskiy/frontcache-server:2.15.0}"
export ORIGIN_SCHEME=http
export ORIGIN_HOST=origin
export ORIGIN_PATHS="/images/ /css/ /js/"

BASE="http://127.0.0.1:$FD_HTTP_PORT"
COMPOSE=(docker compose -p "$PROJECT" -f "$SELF_DIR/docker/docker-compose.yml")

PASS=0; FAIL=0
ok()   { printf '  \033[32mPASS\033[0m  %s\n' "$1"; PASS=$((PASS+1)); }
bad()  { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; [ -n "${2:-}" ] && printf '        %s\n' "$2"; FAIL=$((FAIL+1)); }

cleanup() {
  if [ "${KEEP:-0}" = "1" ]; then
    echo; echo ">>> KEEP=1 - stack left running on $BASE  (stop it with:"
    echo "    docker compose -p $PROJECT -f $SELF_DIR/docker/docker-compose.yml down -v)"
  else
    echo; echo ">>> Tearing down ..."
    "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1
  fi
}
trap cleanup EXIT

echo ">>> Starting the stack ($FC_IMAGE) ..."
"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1
if ! "${COMPOSE[@]}" up -d --wait --wait-timeout 120; then
  echo >&2 "ERROR: stack did not come up"
  "${COMPOSE[@]}" ps
  "${COMPOSE[@]}" logs --tail 40
  exit 1
fi

# The `--wait` above waits on the healthchecks; nginx has none, so give it its moment.
for _ in $(seq 1 30); do
  curl -fsS -o /dev/null "$BASE/" 2>/dev/null && break
  sleep 1
done

echo
echo ">>> Checks"

# ---- 1. the stack serves, and caches ----------------------------------------
# x-frontcache-trace asks Frontcache to report what it did in the response headers. It is also
# check 4: a hyphenated x-frontcache-* request header that survives the nginx hop.
BODY="$(curl -fsS "$BASE/" 2>/dev/null)"
case "$BODY" in
  *"origin home"*) ok "GET / is served through the front door" ;;
  *) bad "GET / did not return the origin page" "got: ${BODY:0:120}" ;;
esac

curl -fsS -o /dev/null -H 'x-frontcache-trace: true' "$BASE/" 2>/dev/null   # warm it
TRACE="$(curl -fsS -D - -o /dev/null -H 'x-frontcache-trace: true' "$BASE/" 2>/dev/null | tr -d '\r')"
if printf '%s' "$TRACE" | grep -qi 'from-cache'; then
  ok "second GET / is served from cache"
else
  bad "no cache hit on the second GET /" "trace headers: $(printf '%s' "$TRACE" | grep -i 'x-frontcache' | head -3)"
fi

# ---- 4. the x-frontcache-* request header reached Frontcache ----------------
if printf '%s' "$TRACE" | grep -qi '^x-frontcache-trace-request'; then
  ok "hyphenated x-frontcache-* request headers survive the proxy hop"
else
  bad "Frontcache did not honour x-frontcache-trace through nginx" \
      "check ignore_invalid_headers / proxy_set_header in the rendered config"
fi

# ---- 3. gzip ----------------------------------------------------------------
ENC="$(curl -fsS -D - -o /dev/null -H 'Accept-Encoding: gzip' "$BASE/" 2>/dev/null | tr -d '\r' | grep -i '^content-encoding:' || true)"
case "$ENC" in
  *gzip*) ok "responses are gzipped for clients that accept it" ;;
  *) bad "no Content-Encoding: gzip" "gzip_proxied any is what makes nginx compress a PROXIED response" ;;
esac

# ---- 2. the dashboard stream is not buffered --------------------------------
# An SSE stream never ends, so curl is expected to time out - what matters is whether any
# bytes arrived BEFORE the timeout. Buffered, we would get nothing at all.
#
# Both paths are checked. The node serves the stream on /fc-dashboard.stream and on the pre-2.7
# /hystrix.stream, and nginx must not buffer EITHER: an exact-match location on one name leaves
# the other falling through to `location /`, which buffers it. That failure is invisible - the
# dashboard simply receives nothing - so a check on one path alone would not have caught it.
#
# The stream needs the node's API key as a Bearer token (401 without it), read from the node's own config.
API_KEY="$("${COMPOSE[@]}" exec -T fc-server sh -c \
  "sed -n 's/^[[:space:]]*front-cache\.api-key[[:space:]]*=[[:space:]]*//p' /opt/frontcache-server/FRONTCACHE_HOME/conf/frontcache.properties" \
  2>/dev/null | tail -1 | tr -d '\r')"
STREAM_OK=1
for STREAM_PATH in fc-dashboard.stream hystrix.stream; do
  STREAM="$(curl -sS --max-time 12 -H 'Accept: text/event-stream' -H "Authorization: Bearer $API_KEY" "$BASE/$STREAM_PATH" 2>/dev/null | head -c 400)"
  if [ -z "$STREAM" ]; then
    STREAM_OK=0
    bad "/$STREAM_PATH produced nothing in 12s" "proxy_buffering off is missing for this path, the API key was refused, or the stream is not enabled on this build"
  fi
done
if [ "$STREAM_OK" = "1" ]; then
  ok "both dashboard-stream paths deliver bytes without waiting for the response to end"
fi

# ---- 5. origin passthrough ---------------------------------------------------
IMG="$(curl -fsS "$BASE/images/logo.png" 2>/dev/null)"
case "$IMG" in
  *"straight from the origin"*) ok "ORIGIN_PATHS bypass Frontcache and hit the origin directly" ;;
  *) bad "/images/ did not reach the origin directly" "got: ${IMG:0:120}" ;;
esac

# ---- 6. a traced page of many includes fits nginx's header buffers -----------
# 40 cold includes (a fresh ?r= each run) -> 41 x-frontcache-trace-request.* headers, ~6 KB of
# response header. With nginx's default proxy_buffer_size (one page, 4k) that is a 502.
R="$(date +%s)$$"
BIG="$(curl -sS -D - -o /dev/null -H 'x-frontcache-trace: true' "$BASE/includes?r=$R" 2>/dev/null | tr -d '\r')"
BIG_STATUS="$(printf '%s' "$BIG" | head -1 | awk '{print $2}')"
BIG_TRACES="$(printf '%s\n' "$BIG" | grep -ci '^x-frontcache-trace-request' || true)"
BIG_BYTES="$(printf '%s' "$BIG" | wc -c | tr -d ' ')"
if [ "$BIG_STATUS" = "200" ] && [ "$BIG_TRACES" -gt 40 ]; then
  ok "a traced page of 40 includes passes nginx ($BIG_TRACES trace headers, $BIG_BYTES bytes of header)"
else
  bad "a traced page of 40 includes: status ${BIG_STATUS:-none}, $BIG_TRACES trace headers" \
      "502 is nginx's 'upstream sent too big header' - proxy_buffer_size on location /"
fi

# ---- TLS on 443 --------------------------------------------------------------
if curl -fsSk -o /dev/null "https://127.0.0.1:$FD_HTTPS_PORT/" 2>/dev/null; then
  ok "TLS front door answers on :$FD_HTTPS_PORT (self-signed demo certificate)"
else
  bad "nothing served on https://127.0.0.1:$FD_HTTPS_PORT"
fi

echo
echo ">>> $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
