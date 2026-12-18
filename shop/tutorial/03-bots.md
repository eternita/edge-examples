# 3. Bots get a different page

**What you will see:** a browser and Googlebot ask for the same product page. Both are served from **one** cache
entry, each with its own TTL. Only Googlebot's copy has the specification table and its JSON-LD, so only crawlers pay
for rendering it.

## Do this

```bash
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=invalidate&filter=*'
curl -s -X POST http://localhost:8000/origin/stats/reset

BROWSER=(-A 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 Safari/605.1.15'
         -H 'Accept-Language: en-US,en;q=0.9' -H 'Sec-Fetch-Mode: navigate')
GOOGLEBOT='Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'

curl -s "${BROWSER[@]}" http://localhost:8080/p/5 | grep -c 'class="specs"'     # 0
curl -s -A "$GOOGLEBOT" http://localhost:8080/p/5 | grep -c 'class="specs"'     # 1
curl -s -A "$GOOGLEBOT" -D- -o /dev/null http://localhost:8080/p/5 | grep 'trace-request.0:'
```

The bot's trace line says `toplevel from-cache ... bot`. It was served from the entry the browser created.

The browser is more than its User-Agent: a browser also sends `Accept-Language` and `Sec-Fetch-Mode`, and curl
sends them here too. Without them, the edge would take curl for a script pretending to be a browser, which is
[chapter 15](15-impostors.md).

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

`"GET /p/{id}": 1` for both visitors, and `"GET /fragments/specs": 1`, for the bot alone. Ask as Googlebot again
and neither moves.

## Why

The page says `x-frontcache-component-maxage: bot:30d, guest:1h`. A crawler can have a month-old product page, while
a shopper should see one that is at most an hour old. That is a **TTL per client type on one entry**, not two
entries: the cache key has no client-type dimension.

The spec table is `<fc:include url="/fragments/specs?id=5" client="bot"/>`. For a guest the edge replaces the marker
with nothing, and the origin never hears about it. The edge decides who is a bot from
[`bots.conf`](../frontcache/conf/bots.conf), where `Googlebot` is a User-Agent substring, and the trace line shows the
outcome as `bot` or `guest`.

A User-Agent is a claim, not a proof. The same file shows how a rule pins Googlebot to Google's published address
ranges, and the guard chapters come back to clients that lie about what they are.

**Read more:** [cache-concept.md §5](https://github.com/eternita/frontcache/blob/main/docs/cache-concept.md#5-the-origin-is-in-charge-of-caching)
(the `bot:` / `guest:` prefixes) and [§6](https://github.com/eternita/frontcache/blob/main/docs/cache-concept.md#6-fragments-and-includes)
(`client=`).

**Checked by** [`tests/edge/chapter-03.hurl`](../tests/edge/chapter-03.hurl).
