# 20. Metrics and logs

**What you will see:** the edge's numbers in the tools you probably already run. Prometheus scrapes the edge, and a
Grafana board shows the hit ratio, pages by visitor type, the guard at work and the latency of hits and misses, while
the simulator runs. Then the four logs, which hold what a metric deliberately never does: the URL.

## Do this

The `metrics` profile adds Prometheus and Grafana to the stack:

```bash
docker compose --profile metrics up -d --wait
DURATION=5m docker compose --profile traffic run --rm traffic all      # in a second terminal
```

| | |
|---|---|
| http://localhost:3000 | Grafana, opening on the **Edge Supply** board (no sign-in, read-only) |
| http://localhost:9090 | Prometheus: try `sum by (type) (rate(frontcache_visitor_requests_total[1m]))` |

Both are bound to 127.0.0.1, like the console. What they read is the edge's own endpoint:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8080/fc-metrics                    # 401: it wants the key
curl -s -H 'Authorization: Bearer CHANGE_ME' http://localhost:8080/fc-metrics | grep -E 'visitor_requests|cache_reads'
```

```
frontcache_cache_reads_total{result="hit",tier="L1"} 0.0
frontcache_cache_reads_total{result="hit",tier="L2"} 1873.0
frontcache_cache_reads_total{result="miss",tier="none"} 211.0
frontcache_visitor_requests_total{type="bot"} 61.0
frontcache_visitor_requests_total{type="customer"} 4.0
frontcache_visitor_requests_total{type="guest"} 702.0
frontcache_visitor_requests_total{type="impostor"} 118.0
```

The board, top to bottom: the **hit ratio** over five minutes, pages a second, guard refusals a second and open
circuit breakers. Then **pages by visitor type** (the crawler, the impostor, signed-in customers, guests), **pages by
edge** (one line now, two in [chapter 22](22-two-edges.md)), **cache reads** by tier, **guard rules acting** (one line
per rule and what it did), the **p99 latency** of a hit and of a miss, and **include combining**.

Now the logs. They are in the edge's container, under `FRONTCACHE_HOME/logs`:

```bash
docker compose exec edge ls /opt/frontcache-server/FRONTCACHE_HOME/logs
```

| log | one line per | the question it answers |
|---|---|---|
| `frontcache-requests.log` | request, **and** per fragment of it: outcome, from-cache or dynamic, ms, bytes, URL, client address, node, visitor type, User-Agent | which URLs are slow or never cached, who asked for them |
| `frontcache-failed-requests.log` | request a guard rule answered (or would have, in a dry run), and each circuit-breaker fallback; the reason column names the rule and the address it counted | who was refused, by which rule (chapters 11-18) |
| `fallback.log` | fragment the edge served from `fallbacks.conf` because the origin failed | what visitors saw during an outage (chapter 9) |
| `error.log` | warning and error, with stack traces: the origin unreachable, a rule that would block `/fc-metrics`, a challenge with no provider (chapter 18) | what went wrong on the node itself |

```bash
docker compose exec edge tail -3 /opt/frontcache-server/FRONTCACHE_HOME/logs/frontcache-requests.log
```

```
2026-12-05T20:17:18,942+0000 b192bd9a-... default-domain GET success include cacheable from-cache 0 512
  "http://localhost/fragments/product-card?id=23" "198.51.100.4" edge-supply-1 guest "default" "Mozilla/5.0 ..." "guest" "-"
```

Each line carries the request id, so one page and its fragments can be pulled out together, and the node's
`front-cache.id`, so the lines of several edges can be told apart once they are shipped somewhere together.

## Watch this number

**Pages by visitor type** on the board, while the simulator runs: `guest` the largest, `bot` the crawler's page a
second, and `impostor` a line of its own, though the impostor sends a browser's User-Agent ([chapter 15](15-impostors.md)).
The guard panel beside it shows the impostor's limit refusing what goes over 20 pages a minute.

## Why

**`/fc-metrics`** is off by default. One line in [`frontcache.properties`](../frontcache/conf/frontcache.properties)
turns it on, and it is read at startup:

```properties
front-cache.metrics.export=prometheus        # none | prometheus | otlp | both
```

It asks for the api key like the rest of the management surface (the scrape config in
[`metrics/prometheus.yml`](../metrics/prometheus.yml) sends it as a bearer token), and the guard has to let it
through. The shipped `guard-rules.conf` starts with `fc-metrics | uri~^/fc-metrics$ | allow` for that, and the node
warns at startup when a rule would block it. `otlp` pushes the same series to a collector instead.

**Nothing is labelled by URL.** A page cache's URLs are unbounded, and a label per URL is how a Prometheus server
runs out of memory. The labels are a small fixed set: the command, the cache tier, the guard rule's name, the visitor
type. So a metric says *how much* and *how fast*, and the request log says *which*. That is why both exist.

The visitor type is counted once per page, never per fragment, and `customer` is counted as itself, not as the
`guest` it is declared like. A guard rule's counter is labelled by what it did: `rejected`, `redirected`, `challenged`,
or `dry-run`, which is how you size a limit before switching it on (chapter 11):

```promql
sum(rate(frontcache_guard_actions_total{result="dry-run"}[5m])) by (name)
```

**Read more:** [console-dashboards.md §2 and §5](https://github.com/eternita/frontcache/blob/main/docs/console-dashboards.md#2-prometheus--grafana--fc-metrics)
(every series, and the logs), and the [log-analytics](https://github.com/eternita/frontcache/tree/main/log-analytics)
stack, which indexes the four logs into Elasticsearch with ready-made dashboards.

**Checked by** [`tests/edge/chapter-20.hurl`](../tests/edge/chapter-20.hurl), which needs the profile:
`docker compose --profile metrics --profile tests run --rm tests --test edge/chapter-20.hurl`. It checks the key, the
series, that Prometheus scrapes the edge and counts a crawler's page, and that Grafana has the board and can reach
Prometheus.
