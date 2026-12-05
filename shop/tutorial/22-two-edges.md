# 22. Two edges

**What you will see:** a second Frontcache node in front of the same origin. The console shows both, a price change
at the origin refreshes both, and a page is rendered once for each, because two edges share a config and nothing
else. That includes the rate limiter's counters, which is the surprise.

```
browser ──▶ edge   :8080 ──┐
browser ──▶ edge-2 :8081 ──┴──▶ origin :8000        console :7080 reads both
```

## Do this

The second edge comes from an override file, because it changes two services already there: the origin has to
invalidate both edges, and the console has to read both.

```bash
export COMPOSE_FILE=compose.yaml:compose.cluster.yaml
docker compose up -d --wait
```

(Keep `COMPOSE_FILE` set for the rest of the chapter. A `docker compose` command without it would put the origin and
the console back to one edge.)

Open http://localhost:7080/realtime: *Edges status* lists `edge` and `edge-2`, and there is a block of circuits for
each. Then view one page at each edge, twice:

```bash
curl -s -X POST http://localhost:8000/origin/stats/reset
for edge in 8080 8081 8080 8081; do
  curl -s -o /dev/null -D- http://localhost:$edge/p/9 | grep -E 'x-frontcache-id|trace-request.0' | cut -d'"' -f1
done
curl -s http://localhost:8000/origin/stats
```

```
x-frontcache-id: edge-supply-1
x-frontcache-trace-request.0: success toplevel dynamic 340 2573
x-frontcache-id: edge-supply-2
x-frontcache-trace-request.0: success toplevel dynamic 345 2573
x-frontcache-id: edge-supply-1
x-frontcache-trace-request.0: success toplevel from-cache 1 2573
x-frontcache-id: edge-supply-2
x-frontcache-trace-request.0: success toplevel from-cache 4 2573
```

Two renders of `/p/{id}` at the origin, one per edge. Now change the price, once, at the origin:

```bash
curl -s -X POST -d id=9 -d price=33.40 http://localhost:8000/admin/price
```

```json
{"id":9,"price":"33.40","tag":"product-9","edges":[{"url":"http://edge:9080","ok":true,"status":200},
 {"url":"http://edge-2:9080","ok":true,"status":200}]}
```

Both edges show `$33.40` on their next view of `/p/9`, each after one render.

**The surprise.** The search limit is ten a minute per address, so one client searching through both edges gets
twenty. From the CDN's side, as the same visitor, which takes the `tls` profile's nginx ([chapter 21](21-front-door.md)),
the one container here on the CDN's network with `curl` in it:

```bash
docker compose --profile tls up -d --wait
for edge in edge-cdn edge-2-cdn; do
  docker compose exec nginx sh -c "for i in \$(seq 12); do curl -s -o /dev/null -w '%{http_code} ' \
    -H 'X-Forwarded-For: 203.0.113.22' http://$edge:9080/search?q=lamp; done; echo"
done
```

```
200 200 200 200 200 200 200 200 200 200 429 429
200 200 200 200 200 200 200 200 200 200 429 429
```

## Watch this number

`GET /p/{id}` in `/origin/stats`: **2** after a price change, one render per edge. Each edge is a cache of its own,
filled by its own traffic, and refreshed by the origin's call to each.

## Why

**One config, nothing shared at runtime.** [`compose.cluster.yaml`](../compose.cluster.yaml) mounts the same
`frontcache/conf` into both edges, as a deployment copies one config to every node, and gives `edge-2` its own
`frontcache.id` (`edge-supply-2`), which goes into `x-frontcache-id` and every log line. The cache, the logs, the
rule Hits and the rate counters are each node's own.

**Invalidation has to reach every node.** The origin calls `invalidate` once per edge in `EDGE_URLS`
([SPEC.md §8](../SPEC.md)), with the api key, which is why a cluster shares one key. Every origin language here
spells out those GETs, so you can see them. A Java app would use `frontcache-agent`'s `FrontCacheAgentCluster`, which
fans one `removeFromCache` out to every node. The console's Invalidate screen does the same for the edges it lists.

**A rate limit is per node.** The limiter counts in memory, on the node that answered. Behind a load balancer that
spreads one client over N edges, `rate:10/1m` lets that client through 10 × N times. Either divide the limit by the
number of edges, or route a client to the same edge every time (by address or a sticky cookie), which most load
balancers can do. The same holds for a GSLB in front of regions (topology #3): each region's edges count their own
visitors, which is usually what you want.

**What the console shows.** *Edges status* polls every edge it lists (`FC_NODES` here, `urls` in its config). The
realtime page streams each edge's circuits side by side. For the total across the cluster, the
[metrics board](20-metrics-and-logs.md) has a *Pages by edge* panel, stacked: start the `metrics` profile with this
file and Prometheus finds `edge-2` by name.

**Read more:** [deployment-usecases.md](https://github.com/eternita/frontcache/blob/main/docs/deployment-usecases.md)
(the three topologies, and cluster invalidation with `FrontCacheAgentCluster`).

**Checked by** [`tests/edge/chapter-22.hurl`](../tests/edge/chapter-22.hurl), which needs the second edge:
`docker compose -f compose.yaml -f compose.cluster.yaml --profile tests run --rm tests --test edge/chapter-22.hurl`.
It checks both edges in the console, a render per edge, one invalidation reaching both, and a visitor refused at one
edge and still served at the other.
