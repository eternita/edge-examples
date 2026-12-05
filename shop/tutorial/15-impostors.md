# 15. Things that claim to be a browser

**What you will see:** a script that sends Chrome's User-Agent and nothing else Chrome sends. The edge classifies it
as an `impostor`, counts it, gives it the crawlers' cache profile, and lets one address have 20 pages a minute. Real
browsers, and clients that say what they are, are not touched.

## Do this

```bash
CHROME='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

curl -s -A "$CHROME" -D- -o /dev/null http://localhost:8080/p/7 | grep 'trace-request.0:'
# ... edge-supply-1 bot "impostor-no-fetch" "impostor"

curl -s -A "$CHROME" -H 'Sec-Fetch-Mode: navigate' -H 'Accept-Language: en' -D- -o /dev/null \
     http://localhost:8080/p/7 | grep 'trace-request.0:'
# ... edge-supply-1 guest "default" "guest"
```

The trace line ends with the rule that decided and the visitor type. Then the simulator's impostor, beside shoppers
with real browsers' headers:

```bash
docker compose --profile traffic run --rm traffic impostor shoppers
```

```
actor         address                requests    2xx    3xx    403    404    429    4xx    5xx failed  chapter
impostor      203.0.113.16                120     40      0      0      0     80      0      0      0  15, 18
shoppers      198.51.100.1-10             331    302     29      0      0      0      0      0      0  12, 13
```

The impostor got 20 pages in each of the two one-minute windows the run touched, and 80 `429`s. Every shopper was
served.

## Watch this number

The console's **Visitor types** screen, http://localhost:7080/visitor-types: the **Hits** of `impostor-no-fetch` and
`impostor-no-language`, and the requests the `impostor` type took. That count comes first, before any rule acts on
it. With the edge's metrics export on (`front-cache.metrics.export`), it is also
`frontcache_visitor_requests_total{type="impostor"}`.

## Why

A browser sends headers that a library does not bother with, on every page: `Sec-Fetch-Mode` (every current browser
since 2020) and `Accept-Language` (always). [`bots.conf`](../frontcache/conf/bots.conf) turns their absence into a
visitor type:

```
@type impostor like bot
impostor-no-fetch    | request-type:toplevel ; ua~Mozilla/ ; !ua~(?i)(bot|crawl|spider|slurp|preview|monitor) ; !header:Sec-Fetch-Mode | impostor
impostor-no-language | request-type:toplevel ; ua~Mozilla/ ; !ua~(?i)(bot|crawl|spider|slurp|preview|monitor) ; !header:Accept-Language | impostor
```

- **Classify, then count, then act.** A type changes nothing until something names it. Look at its share first: if
  the type is most of your traffic, something in front of the node strips the headers (a proxy or CDN that forwards
  only the ones it knows), and the rules must go until it does not.
- **`like bot`** gives an impostor the crawlers' cache profile, which is what it is: the month-old product page, and
  the spec table. A type is its base everywhere nothing names it.
- **`request-type:toplevel`**: an include reaches the origin with the edge's headers, not the browser's. Without it,
  every fragment of a real browser's page would be an impostor.
- **The crawler exemption** (`!ua~(?i)(bot|crawl|...)`) leaves anything that says it is a crawler to the keyword lines
  below. curl and python-requests do not claim to be a browser, so they are guests.
- The guard doc has two more rules, on client hints (`Sec-CH-UA`). Browsers send those only over HTTPS, and this
  store is plain HTTP, so they are not here.

Then a guard rule decides what an impostor gets:

```
impostor-limit | client-type:impostor ; rate:20/1m | challenge pow else reject:429 Too Many Requests
```

That is 20 pages a minute per address, and then, on this node, a `429`. [Chapter 18](18-challenge.md) is about the
`challenge` part. A scraper that copies every header a browser sends passes all of this. Rate limits and the honeypot
([chapter 16](16-honeypot.md)) catch others.

**Read more:** [guard-getting-started.md §4.5](https://github.com/eternita/frontcache/blob/main/docs/guard-getting-started.md#45-telling-browsers-from-things-that-claim-to-be-one).

**Checked by** [`tests/edge/chapter-15.hurl`](../tests/edge/chapter-15.hurl).
