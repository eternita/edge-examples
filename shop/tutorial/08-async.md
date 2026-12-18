# 8. Async includes

**What you will see:** every page ends with an analytics beacon. The edge calls it on every page view, including
views served entirely from the cache, and waits for none of them. The origin counts every view, and a slow beacon
makes no page slower.

## Do this

```bash
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=invalidate&filter=*'
curl -s -X POST http://localhost:8000/origin/stats/reset
for i in 1 2 3; do curl -s -o /dev/null http://localhost:8080/; done
curl -s http://localhost:8000/origin/stats
```

Then make the beacon take 3 seconds and time a page:

```bash
curl -s http://localhost:8000/origin/chaos -H 'Content-Type: application/json' \
  -d '{"mode": "slow", "ms": 3000, "path": "/fragments/beacon"}'
curl -s -o /dev/null -w '%{time_total}s\n' http://localhost:8080/
curl -s http://localhost:8000/origin/chaos -H 'Content-Type: application/json' -d '{"mode": "ok"}'
```

## Watch this number

`"GET /": 1` and `"beacons": 3`: one render, three views counted. With the 3-second beacon, the page still comes back
in milliseconds.

## Why

The marker at the end of every page is

```html
<fc:include url="/fragments/beacon?page=home" call="async"/>
```

`call="async"` is fire-and-forget. The edge makes the call and inserts nothing, so the marker becomes an empty string
and there is nothing to wait for. Use it for what has to reach the origin on every view and must never slow a cached
page: view counters, "recently viewed", an audit trail. It gets no fallback, since nothing was waiting for it, and it
is never [combined](07-combining.md).

Caching usually makes a page view invisible to the app behind it. An async include gives the app its view back
without giving up the cache, so analytics that ran inside the app keep working when the cache goes in.

An async call still costs the edge a thread from the same pool as the other includes, for as long as the origin takes
to answer. A beacon that is slow under load takes threads from the fragments that are waited for. Keep it cheap.

**Read more:** [cache-concept.md §6, Fragments and includes](https://github.com/eternita/frontcache/blob/main/docs/cache-concept.md#6-fragments-and-includes)
(`call`).

**Checked by** [`tests/edge/chapter-08.hurl`](../tests/edge/chapter-08.hurl).
