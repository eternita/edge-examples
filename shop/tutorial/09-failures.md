# 9. When the origin fails

**What you will see:** the origin starts answering every request with a 500, then stops answering at all. Pages in
the cache keep being served. A page that is not cached gets a fallback: for the home page a page of its own, and for
anything else a one-line default. After enough failures a circuit breaker opens and the edge stops asking the origin
at all. When the origin comes back, the edge notices within seconds.

## Do this

Open the console's **Realtime monitor**, http://localhost:7080, next to a terminal.

```bash
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=invalidate&filter=*'
curl -s -o /dev/null http://localhost:8080/p/3                       # one cached page

curl -s http://localhost:8000/origin/chaos -H 'Content-Type: application/json' -d '{"mode": "error"}'
curl -s -X POST http://localhost:8000/origin/stats/reset
```

Now, in a browser or with curl:

| request | what you get |
|---|---|
| `/p/3` | `200`, the whole page from the cache. The greeting and cart badge say "Sign in" and "Cart": they are never cached, so they come from fallback files |
| `/` | `503`, "We will be right back", under the store's real header, which came from the cache |
| `/c/lighting` | `503`, `...: Default Fallback for http://localhost:8080/c/lighting`: no fallback is configured for it |

Then 80 visitors ask for a page the origin cannot render:

```bash
for i in $(seq 80); do curl -s -o /dev/null http://localhost:8080/c/tools; done
```

On the Realtime monitor the `Cache-Miss` command turns to **Circuit Open**. Make the origin go away altogether, and `/p/3` still
works:

```bash
curl -s http://localhost:8000/origin/chaos -H 'Content-Type: application/json' -d '{"mode": "down"}'
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8080/p/3                    # 200
```

Bring it back. Within 5 seconds the breaker lets one request through, it succeeds, and the circuit closes:

```bash
curl -s http://localhost:8000/origin/chaos -H 'Content-Type: application/json' -d '{"mode": "ok"}'
sleep 5; curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8080/c/tools       # 200
```

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

Of the 80 requests for `/c/tools`, between 30 and 50 reached the origin. Then the breaker opened, and the rest got
their fallback in a millisecond without touching it. A failing origin is not also sent the full traffic.

## Why

**The cache first.** A cached entry is served without asking the origin, so an outage is invisible on every page
that was in the cache when it began. Soft refresh ([chapter 6](06-soft-refresh.md)) extends that past expiry: a
refresh that fails leaves the old copy where it was.

**Fallbacks** are in [`fallbacks.conf`](../frontcache/conf/fallbacks.conf): a pattern over the whole URL and a file
in [`frontcache/fallbacks/`](../frontcache/fallbacks/). They are served only when the origin fails **and** the cache
has nothing, with a `503` and `Cache-Control: no-store`, so no browser or CDN keeps one. A fallback page is a page
like any other: its `<fc:include>` of the header was resolved from the cache. A fragment can have its own fallback,
which is how the personal fragments degrade to "Sign in" inside an otherwise normal page.

**The circuit breaker** wraps every origin call. In
[`resilience.properties`](../frontcache/conf/resilience.properties) it opens once at least 50 calls in its rolling
window have failed half the time (`requestVolumeThreshold`, `errorThresholdPercentage`), and it tries one call again
after 5 seconds (`sleepWindowInMilliseconds`). It counts every failed origin call on the cache-miss path, the beacons
of the pages above included, which is why fewer than 50 of the 80 got through. While it is open the origin gets time
to recover instead of a queue of retries.

`reload-resilience` (`/frontcache-io?action=reload-resilience`, or the console) re-reads that file, and also resets
every breaker. The chapter's test uses it to start from a closed circuit.

**Read more:** [resilience-command-flow.md](https://github.com/eternita/frontcache/blob/main/docs/resilience-command-flow.md)
and its [Fallbacks](https://github.com/eternita/frontcache/blob/main/docs/resilience-command-flow.md#fallbacks) section.

**Checked by** [`tests/edge/chapter-09.hurl`](../tests/edge/chapter-09.hurl).
