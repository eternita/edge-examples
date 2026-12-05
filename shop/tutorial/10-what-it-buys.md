# 10. What it buys

**What you will see:** the same product page under load, straight from the origin and through the edge, side by side.
On a laptop the edge serves about 50 times the throughput at a 20th of the p99, and the origin renders the page
once.

## Do this

The `load` profile runs [oha](https://github.com/hatoo/oha) on the compose network: 20 connections for 10 seconds,
as fast as they go. First the origin, then the edge:

```bash
LOAD_URL=http://origin:8000/p/5 docker compose --profile load run --rm load
curl -s -X POST http://localhost:8000/origin/stats/reset
docker compose --profile load run --rm load                          # http://edge:9080/p/5
curl -s http://localhost:8000/origin/stats
```

`LOAD_CONNECTIONS` and `LOAD_DURATION` change the other two settings.

## Watch this number

One run on an Apple-silicon laptop under Docker Desktop. Yours will differ, but the ratio should not:

| | requests/s | p99 | origin page renders |
|---|---:|---:|---:|
| origin, `:8000` | 126 | 166 ms | 1,240, one per request |
| edge, `:8080` | 6,764 | 7.3 ms | 2 |

The origin's numbers are its 150 ms "database query" (`ORIGIN_DELAY_MS`) at 20 connections: it cannot do better than
20 / 0.15 s. The edge's are the cost of reading a cache, splicing fragments and asking the origin for the cheap ones.

## Why

Read `/origin/stats` after the edge run. Nearly all of the origin's requests are the ones a cached page still makes:
`/fragments/greeting`, `/fragments/cart-badge` and the beacon, once per view each. They run no query, which is what
[chapter 2](02-personalised-page.md) was for. The page, the header and the promo are rendered a few times at most,
and the stock line about once per 10 seconds, thanks to [chapter 6](06-soft-refresh.md). `queries` stays in single
digits. (The spec table is not there at all: oha is not a bot, see [chapter 3](03-bots.md).)

Two things to know before quoting these numbers:

- **The origin's side is flattering to it.** Straight from `:8000` the page comes back with its `<fc:include>` markers
  unresolved: nobody fetched the header, the cards or the stock line. A real page without Frontcache would cost the
  origin all of them. For an A/B that keeps everything else the same, Frontcache's own
  [value.md](https://github.com/eternita/frontcache/blob/main/docs/value.md) swaps the cache processor for a no-op one
  instead, on a replay of production traffic.
- **The edge's defaults have limits, and this load is near one.** A few cached fragments reach the origin even so (the
  "handful" above). Under a burst, the cache lookup's bulkhead (`Cache-Hit` in
  [`resilience.properties`](../frontcache/conf/resilience.properties), a semaphore of 10 in a fresh install) rejects
  some lookups, and a rejected lookup is treated as a miss. The shop's file raises it to 200 (chapter 23 says why);
  set it back to 10 and run with `LOAD_CONNECTIONS=50`, and the console's Realtime monitor shows *Semaphore Rejected*
  climbing on `Cache-Hit` and *Threadpool Rejected* on the origin calls, and `/origin/stats` shows pages and headers
  rendered dozens of times. Sizing those pools is part of operating an edge.

**Read more:** [value.md](https://github.com/eternita/frontcache/blob/main/docs/value.md), in particular
[How to read these numbers honestly](https://github.com/eternita/frontcache/blob/main/docs/value.md#6-how-to-read-these-numbers-honestly).

**Checked by** [`tests/edge/chapter-10.hurl`](../tests/edge/chapter-10.hurl): a load test is too noisy to assert on,
so the test holds the countable part still. 200 views through the edge cost one page render and at most two stock
renders, while 10 views straight from the origin cost 10 of each.
