# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Runnable examples for Frontcache, a reverse-proxy / servlet-filter page-fragment cache. They moved here from the
Frontcache repository's `examples/` (`eternita/frontcache`, checked out beside this one as `../frontcache`), which
keeps the product source, the docs and the log-analytics stack. Apache-2.0.

Each top-level directory is a **standalone project**: `shop/` (Docker Compose: the Edge Supply demo store) and
`front-door/` (nginx, Docker / VM scripts). There is no build at the root.

## Examples consume the published artifacts, never the source

They resolve `org.frontcache:*` from `https://repo.eternita.co/maven2` and run the published
`pavlikovskiy/frontcache-server` image, exactly as an application would - so each stays copyable on its own. (The
retired `frontcache-jsp` once declared `includeBuild('../..')` to compile against the source, and had to drop it.)
**Never reintroduce a composite build, or a relative path out of a project directory.** To try the Java origin against
an unreleased core, `./gradlew publishToMavenLocal` in `../frontcache` and build it without Docker with
`mvn package -Dfrontcache.version=<that version>` (Maven reads `~/.m2` first) - and commit no such version; for the
edge, set `FC_VERSION` to an RC image.

Links into the Frontcache docs are absolute `https://github.com/eternita/frontcache/blob/main/docs/...` URLs; a
relative path out of this repository resolves to nothing on GitHub. The `docs/...` mentions in the
`shop/frontcache/conf/*` comments are copies of the files Frontcache ships and name its docs the way those do.

## Running them

Everything runs in Docker. Outside it, the Java origin needs **JDK 25** - Frontcache is Java 25 bytecode and Jakarta
EE 10 (`jakarta.servlet`), so it will not load on an older JVM or in a `javax.servlet` container.

### The shop

`shop/` is **Edge Supply**: one store defined in `shop/SPEC.md`, an origin per language under `shop/origins/<lang>/`
(`node` - the reference - `python`, `go`, `rust`, `php`, `java`; `SHOP_LANG` picks one), the published edge and console images, a Hurl suite, a k6 traffic simulator in
`shop/traffic/`, the tutorial in `shop/tutorial/` (chapters 0-23, one `tests/edge/chapter-NN.hurl` each:
0-10 caching, 11-18 the guard, 19-23 operating it), and the lab in `shop/lab/` (the demo in a browser, `tests/lab/`).

```bash
cd shop && docker compose up -d --wait                  # store :8080 (edge), :8000 (origin), console 127.0.0.1:7080
docker compose --profile tests run --rm tests           # tests/origin (the contract) + tests/edge (one per chapter)
docker compose --profile load run --rm load             # oha against the edge; LOAD_URL=http://origin:8000/p/5 for the origin
docker compose --profile traffic run --rm traffic all   # k6 actors for the guard chapters; DURATION=20s CHECK=1 asserts them
docker compose --profile traffic run --rm traffic sale  # chapter 23: every actor, 40 shoppers, a merchant marking SALE down
docker compose -f compose.yaml -f compose.filter.yaml up -d --wait   # the Java origin with Frontcache inside, no edge container
docker compose --profile metrics --profile tls up -d --wait          # Prometheus :9090 + Grafana :3000 (20), nginx :8443 (21)
docker compose -f compose.yaml -f compose.cluster.yaml up -d --wait  # a second edge on :8081 (22)
docker compose --profile lab up -d --wait                            # the lab, 127.0.0.1:8090
docker compose --profile lab --profile tests run --rm tests --test lab/lab.hurl
```

- **Shared, never per language:** `templates/` (Mustache), `data/products.json`, `static/`, `frontcache/conf/`,
  `frontcache/fallbacks/`, `tests/`, `tutorial/`. An origin owns only routing, headers, sessions, the combine handler and `/origin/*`. A behaviour change
  goes into `SPEC.md` and `tests/origin/` first, then into every origin.
- **`tests/origin/` is the definition of done** for an origin. Where `SPEC.md` and the suite disagree, fix the spec.
- **`frontcache/conf/` is the release's shipped config** with the shop's changes marked `Edge Supply`. When the
  pinned release moves, re-copy the new defaults (`docker cp` from `/opt/frontcache-defaults/conf` in the server
  image) and re-apply the marked changes, so the files stay a fresh install's plus the shop's.
- **`/origin/stats` is the tutorial's number.** Keep its keys stable (`"<METHOD> <route>"`): chapter tests and the
  tutorial quote them.
- **A chapter and its test change together.** `tutorial/NN-*.md` says what `tests/edge/chapter-NN.hurl` asserts; a
  number that moves in one moves in the other. A chapter that turns chaos on or opens a breaker resets them first
  (`tests/clean-start.hurl` does it for the whole suite), so one failed run does not fail the next.
- **The guard chapters' addresses.** The edge trusts `X-Forwarded-For` only from the `cdn` network's range
  (`10.250.80.128/25`, `front-cache.client-ip.trusted-proxies`). The simulator and `{{cdn}}` in the tests arrive from
  there with a visitor's address in it; `{{edge}}` arrives over the compose network, which is trusted by nothing (the
  "break it first" of chapter 13, and `VIA=direct` in the simulator). `{{edge_ip}}` is the edge's fixed `10.250.80.2`.
  The subnet, the edge's address and `trusted-proxies` change together. Simulated visitors use the RFC 5737
  documentation ranges, one fixed address per actor (`traffic/README.md`); `conf/admins.txt` is the private ranges.
- **A rate limit outlives a test file** (fixed one-minute windows, per node, kept across `reload-guard-rules`). A test
  that needs one sends until refused (`retry` on `HTTP 429`, at least 2×limit tries: a burst can straddle a window
  boundary) from an address only it and the matching actor use, and asserts "at most N reached the origin", so a
  second run straight after the first passes. Never spend the `{{edge}}` client's own budget on a path an earlier
  chapter uses (`/login` POSTs: chapters 2, 4, 12).
- **A browser in a test sends `Sec-Fetch-Mode` and `Accept-Language`**; a `Mozilla/` User-Agent without them is
  chapter 15's `impostor` (bot profile, rate-limited).
- **Every origin renders the same bytes.** Templates, the §4 headers, status codes, `/origin/*` JSON, the combine
  envelope and the counters match Node's exactly (Mustache escaping included: mustache.js also escapes `'`, `/`, the
  backtick and `=`, so each origin sets that escaper). Elsewhere an origin is idiomatic for its language - redirect
  bodies, number parsing and the like are not ported from Express. Diff a new or changed origin against `origins/node`
  for a list of URLs with the stamp normalised; `tests/origin` alone does not catch an escaping or whitespace
  difference.
- **The Java origin runs both topologies.** `compose.filter.yaml` replaces the `edge` service with it under the
  `filter` Spring profile (`FilterMode.java`): `:9080` through `FrontCacheFilter`, `:8000` without it, on the edge's
  names and addresses, with `frontcache/conf` as its `FRONTCACHE_HOME/conf`, and runs `compose.yaml`'s suite as it
  is - chapter 9 included, since 2.15.0 treats an app's 5xx in a filter as an origin failure.
- **Two rules hold a client instead of refusing it faster** (chapter 23): `login-flood`'s `delay:3s => reject:429` and
  `crawl-pace`'s `pace:`. A hold slows only a client that waits for each answer, so the stuffer is one VU that does
  (`constant-vus`, not an arrival rate, which would open a VU per request and never slow down), and CHECK asserts its
  refusals are held rather than that most of its requests are refused. `chapter-14.hurl` and `chapter-23.hurl` assert
  the hold's `duration`; a test that sends a bot or impostor User-Agent to `/c/` or `/p/` more than ten times in a few
  seconds from one address is paced too.
- **The operating chapters' services are opt-in.** `metrics` and `tls` are profiles (pure additions);
  `compose.cluster.yaml` is an override file, because a second edge changes the origin's `EDGE_URLS` and the console's
  `FC_NODES`. Chapters 20-22's tests need them, so the `tests` command (filter mode runs the same one) leaves those three
  files out; a new chapter that needs nothing extra must still match those globs. Keep the extra services' ports on
  127.0.0.1 (the lab's 8090 too) except nginx's 8443 and edge-2's 8081, which stand for public ones.
- **Chapter 19 rewrites `frontcache/conf/guard-rules.conf`** through `set-config` (the bind mount) and puts it back
  from what it read, dropping a `checkout-closed` line a failed run left. The edge leaves `*.backup-*` beside it, which
  `.gitignore` covers. If `git diff frontcache/conf` shows that rule after a run, the run failed half-way.
  On a Linux host the rewritten file is the container user's (root) and mode 0600 - Frontcache (as of 2.14.0) moves a
  fresh temp file over it - so `chown` it back before `git diff` (CI's `operating` job does). For the same
  reason the filter-mode app runs as root (`compose.filter.yaml`): as the image's uid 10001 it cannot create
  the backup in a directory the checkout's owner owns.
- **`front-cache.origin-scheme=http` is what lets nginx send `X-Forwarded-Proto`** (chapter 21). The edge believes the
  header from the cdn range and writes https and `https-port` into redirects; under the default, `match`, it would also
  call the origin on https, which no origin language speaks. Keep the two together: the header without the setting
  fails every sign-in through the door, the setting without the header sends it to `http://localhost:8080`.
  `chapter-21.hurl`'s last request pins both. (Through 2.14.0 there was no setting, and the door rewrote the redirect
  with `proxy_redirect` instead.)
- **The lab adds no behaviour.** `shop/lab/` (plain Node, no dependencies, a static page) only makes requests a chapter
  already makes; a new behaviour goes into a chapter and its test first, then a button. It sends to the edge over
  the compose network with `node:http`, never `fetch()` (which adds `Sec-Fetch-Mode` and `Accept-Language`, the
  headers chapter 15 classifies by). Its actors are `traffic/actors.js` (mounted) run by the k6 binary its image
  copies from the `traffic` service's image - **the `K6_IMAGE` in `lab/Dockerfile` moves with that image** - one
  process per actor, stopped with SIGINT: k6 2.x has no `externally-controlled` executor and cannot pause a running
  scenario. It never gets the Docker socket. `tests/lab/` checks each panel against its chapter; like chapters 20-22
  it is out of the `tests` command's globs and runs in CI's `operating` job.
- CI: `.github/workflows/shop.yml` runs the stack, the suite and then `traffic all` and `traffic sale` with `CHECK=1`,
  per origin language, and an `operating` job runs everything (cluster, metrics, tls, lab) on the Node origin.

The front-door example has an executable check of its own (it needs Docker, so nothing runs it in CI):

```bash
cd front-door && ./smoke-test.sh
```

It brings the two-container compose stack up on 8080/8443 against a stand-in origin and asserts the six things the
nginx template exists to get right (cache hit on the second request, unbuffered `/fc-dashboard.stream` and
`/hystrix.stream` - read with the node's API key -, gzip on proxied responses, `x-frontcache-*` headers surviving the
hop, `ORIGIN_PATHS` bypass, and a traced page of 40 includes fitting nginx's header buffers). `KEEP=1` leaves the stack up;
`FC_IMAGE=…` pins a different image. Run it after touching `render-nginx-site.sh`, `docker/`, or `vm/`.

Render the nginx config without installing anything:

```bash
FRONTCACHE_HOST=fc-server ORIGIN_HOST=origin.example.com front-door/render-nginx-site.sh | less
```

## Conventions that are easy to break

**The Frontcache version is hard-coded here, and moves at a Frontcache release.** Every README, and in
`front-door/` the `docker/.env.example`, `docker/docker-compose.yml` and `smoke-test.sh` image defaults, and in `shop/`
the `.env.example` and `compose.yaml` `FC_VERSION` defaults and `origins/java/pom.xml` (`frontcache.version`). Grep for the
old version and change every hit, together with the Frontcache repository's own docs. The examples deliberately
**pin an exact version**, so keep `latest` out of them.

**Topologies and ports are Frontcache's numbering**: **#1** filter inside a Java app, **#2** standalone proxy in
front of an app in any language, **#3** GSLB → N standalone edges → Java origin that also runs the filter. Standalone
server 9080, console 7080, the shop's edge 8080 (→ 9080) and origin 8000 - and in filter mode the Java origin takes the
edge's 8080 (→ 9080, through the filter) beside its own 8000. `front-cache.http-port` / `https-port` are the
**client-facing** ports (80/443 behind a TLS terminator), not the port Frontcache listens on, because they drive
redirect rewriting. The server image publishes **9080** and terminates no TLS - that is why `front-door/` exists.

**The `x-frontcache-component-*` header contract** is owned by Frontcache's `docs/cache-concept.md`;
`shop/SPEC.md` echoes it, and `shop/SPEC.md` §7 follows its `include-combining.md`. When
it changes there, it changes here.

**Nothing here needs credentials.** API keys and TLS material are placeholders (`CHANGE_ME`, `YOUR_API_KEY`,
self-signed certs from `front-door/tls/make-self-signed.sh`).

**Build output stays out of git** - see `.gitignore` (`front-door/docker/.env`, `shop/.env`, and the shop origins'
`node_modules/`, `.venv/`, `target/` and `vendor/`).
