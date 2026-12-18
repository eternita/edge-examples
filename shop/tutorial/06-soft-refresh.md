# 6. Serve stale while revalidating

**What you will see:** a product page's stock line lives for 10 seconds. When it expires, the edge goes on serving
the old line and sends **one** request to the origin for a new one, in the background. Make the origin take 3 seconds
to answer it, and no visitor waits for those 3 seconds.

## Do this

```bash
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=invalidate&filter=*'
curl -s -X POST http://localhost:8000/origin/stats/reset
curl -s -o /dev/null http://localhost:8080/p/7                       # caches the page and its stock line

# the origin gets slow - for the stock line only, so the rest of the page is not in the way
curl -s http://localhost:8000/origin/chaos -H 'Content-Type: application/json' \
  -d '{"mode": "slow", "ms": 3000, "path": "/fragments/stock"}'

sleep 11                                                             # the stock line has expired
for i in 1 2 3 4 5 6; do curl -s -o /dev/null -w '%{time_total}s\n' http://localhost:8080/p/7; done
```

Six page views, each in milliseconds, although the stock line they include has expired and the origin takes 3
seconds to render a new one. Switch the origin back:

```bash
curl -s http://localhost:8000/origin/chaos -H 'Content-Type: application/json' -d '{"mode": "ok"}'
```

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

`"GET /fragments/stock": 2`: the first render, and **one** refresh for six visitors. Three seconds later the refresh
is back in the cache, and the next view shows a new stamp on the stock line.

## Why

The stock fragment says:

```
x-frontcache-component-maxage: 10s
x-frontcache-component-refresh: soft
```

With `refresh: regular`, the default, an expired entry is a miss. Every visitor who arrives before the new copy is
back waits for the origin, and each of them asks it. Under load that is a **thundering herd**: run
[chapter 10](10-what-it-buys.md)'s load at 20 connections with the stock line on `regular`, and the origin renders it
about 20 times every 10 seconds, once per connection that found it expired.

With `soft`, the first visitor after expiry gets the old copy and starts one background refresh. The refresh is
single-flight per URL, so the visitors behind it get the old copy too without starting another, and the entry is
overwritten when the refresh succeeds. A refresh that **fails** leaves the old copy in place, which is what
[chapter 9](09-failures.md) relies on. The same load then renders the stock line about once per 10 seconds.

The product page itself is `soft` too (`bot:30d, guest:1h`), for the same reason at a longer scale.

Two cases are not served stale. A signed-in customer ([chapter 4](04-visitor-types.md), `no-store`) waits for a fresh
copy, because the refresh would carry their cookie and store what the origin rendered for them. The cache warmer
refreshes in line, so that its pacing means something.

**Read more:** [cache-concept.md §5](https://github.com/eternita/frontcache/blob/main/docs/cache-concept.md#5-the-origin-is-in-charge-of-caching)
(`x-frontcache-component-refresh`).

**Checked by** [`tests/edge/chapter-06.hurl`](../tests/edge/chapter-06.hurl).
