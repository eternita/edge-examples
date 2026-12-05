# Edge Supply

A small demo store with [Frontcache](https://github.com/eternita/frontcache) in front of it, and a tutorial for its
caching and its guard built on the store. Each page is cut into fragments with their own TTLs and tags. Bots get the
SEO version, signed-in customers stop seeing the sign-up offer, and a price change refreshes exactly the fragments
that show it. A traffic simulator plays scrapers, a search flood, a credential stuffer and a scanner against it, and
the edge's guard turns each one away before it reaches the origin.

The store is defined once, in [SPEC.md](SPEC.md), and its origin exists in six languages. Changing the language
changes nothing else: the edge, its config, the templates and the tests are the same for all of them, and the same
suite passes against each.

| `SHOP_LANG` | stack | |
|---|---|---|
| `node` | Express 5 | [origins/node](origins/node/) - the reference implementation |
| `python` | Flask 3 on gunicorn | [origins/python](origins/python/README.md) |
| `go` | `net/http`, the standard library | [origins/go](origins/go/README.md) |
| `rust` | axum and tokio | [origins/rust](origins/rust/README.md) |
| `php` | plain PHP 8 on Apache, APCu for the shared state | [origins/php](origins/php/README.md) |
| `java` | Spring Boot 3; also runs Frontcache **inside** itself, as a servlet filter | [origins/java](origins/java/README.md) |

## Run it

You need Docker with Compose v2. Docker Desktop, OrbStack, Colima, Rancher Desktop and Podman Compose all work.

```bash
cd shop
docker compose up -d --wait
```

| | |
|---|---|
| http://localhost:8080 | the store, through the edge (Frontcache 2.14.0, the published image) |
| http://localhost:8000 | the same store straight from the origin, plus its counters at `/origin/stats` |
| http://localhost:7080 | the Frontcache console: realtime stats, cached keys, config (bound to 127.0.0.1) |

Three more pieces are there for the operating chapters, and `up` leaves them out: `--profile metrics` adds Prometheus
(:9090) and Grafana (:3000), `--profile tls` adds nginx terminating TLS on https://localhost:8443, and
`compose.cluster.yaml` adds a second edge on :8081 (chapters 20-22).

**The demo in a browser.** `--profile lab` adds [the lab](lab/README.md) on http://localhost:8090: one page that sends
requests through the edge as a browser, a crawler or an impostor, switches the origin's chaos, changes a price, starts
and stops the simulator's actors, and graphs the numbers the chapters end on. It runs the demo in a screen-share with no
terminal:

```bash
docker compose --profile lab up -d --wait
```

The first `up` builds the origin image from source: under a minute for Node, Python, Go and PHP, a few minutes for
Rust and Java. `docker compose down -v` removes everything, including the edge's cache.

Another language is one variable away, either in `.env` or for a single command:

```bash
docker compose down -v
SHOP_LANG=go docker compose up -d --build --wait
```

**The same store with Frontcache inside the app.** Everything above is Frontcache's topology #2, a standalone edge in
front of an origin in any language. The Java origin can also run topology #1, Frontcache as a servlet filter in the
app itself with no edge container. `compose.filter.yaml` swaps it in, on the same ports, and the tests, the console
and the simulator work unchanged (see [origins/java](origins/java/README.md#with-the-filter-inside-topology-1)):

```bash
docker compose -f compose.yaml -f compose.filter.yaml up -d --build --wait
```

To see fragment caching, tick **show render stamps** in the footer. Every fragment then shows when, and by which
origin language, it was rendered. Reload: the header's stamp stays put, the cart badge's changes on every view, and
the stock line changes every 10 seconds.

## The tutorial

[tutorial/](tutorial/README.md) is twenty-four short chapters on this store: eleven on caching, eight on the guard and
five on operating it.
Each one is a scenario to try, a number to watch and an explanation, and each has a test in
[tests/edge/](tests/edge/) that checks the chapter is still true.

| # | chapter | the number |
|---|---|---|
| 0 | [Start](tutorial/00-start.md) | |
| 1 | [Nothing is cached until the origin says so](tutorial/01-origin-decides.md) | origin renders: 2 for `/cart`, 1 for `/` |
| 2 | [A personalised page, mostly cached](tutorial/02-personalised-page.md) | per page view, 2 origin requests and 0 queries |
| 3 | [Bots get a different page](tutorial/03-bots.md) | one page render for browsers and bots; spec renders only for bots |
| 4 | [Visitor types](tutorial/04-visitor-types.md) | the promo is gone for signed-in customers, from the same cache entry |
| 5 | [Invalidation by tag](tutorial/05-invalidation.md) | one call: 1 page and 1 card re-rendered, 3 pages show the new price |
| 6 | [Serve stale while revalidating](tutorial/06-soft-refresh.md) | a 3-second origin, 7 visitors, 0 of them waiting, 1 refresh |
| 7 | [Include combining](tutorial/07-combining.md) | 24 cold cards: 1 origin request and 1 query, against 24 and 24 |
| 8 | [Async includes](tutorial/08-async.md) | every view counted at the origin, cached or not; no page waits for it |
| 9 | [When the origin fails](tutorial/09-failures.md) | cached pages keep working; the breaker stops the edge asking |
| 10 | [What it buys](tutorial/10-what-it-buys.md) | throughput and p99 at the origin and at the edge, side by side |
| 11 | [Exemptions first, dry-run always](tutorial/11-exemptions-dry-run.md) | a scanner by address: the rule's Hits, 0 origin renders |
| 12 | [Logged-out visitors never reach /account](tutorial/12-account-gate.md) | origin renders of `/account` without a session: 0 |
| 13 | [One loud client](tutorial/13-one-loud-client.md) | 10 searches a minute reach the origin; shoppers refused: 19 when the edge trusts no proxy, 0 when it does |
| 14 | [Credential stuffing](tutorial/14-credential-stuffing.md) | 10 sign-ins a minute per address; the form and other customers untouched |
| 15 | [Things that claim to be a browser](tutorial/15-impostors.md) | the `impostor` type's Hits; 20 pages a minute each |
| 16 | [A honeypot](tutorial/16-honeypot.md) | `honeypot#<address>` names the scraper, not the proxy; the origin is never asked |
| 17 | [Admin by address](tutorial/17-admin-by-address.md) | `/admin/` from the internet: 403, 0 at the origin |
| 18 | [Hand off to a challenge](tutorial/18-challenge.md) | no provider on this node, so the `else` answers, and says why |
| 19 | [The console](tutorial/19-console.md) | a rule saved through `set-config`: refusing on the next request, no restart |
| 20 | [Metrics and logs](tutorial/20-metrics-and-logs.md) | pages by visitor type on a Grafana board; the four logs and what each answers |
| 21 | [A front door](tutorial/21-front-door.md) | the redirect's port: 9080 never, 8080 without the door, 8443 through it |
| 22 | [Two edges](tutorial/22-two-edges.md) | one price change, two edges fresh, one render at each; a rate limit per node |
| 23 | [Flash sale](tutorial/23-flash-sale.md) | every actor at once: no shopper refused, 93% of their pages from the cache |

The fastest look is the trace headers the edge adds to every response (`front-cache.log-to-headers=true`), one line
per fragment, saying whether it came `from-cache` or from the origin (`dynamic`), and the origin's counters, which
every chapter ends on:

```bash
curl -s -D- -o /dev/null http://localhost:8080/ | grep trace-request
curl -s http://localhost:8000/origin/stats
```

The guard chapters add the **traffic simulator** ([traffic/](traffic/README.md)): k6 playing named clients, each from
an address of its own, which prints what each one got back:

```bash
docker compose --profile traffic run --rm traffic all
```

Every chapter's scenario is also a button in [the lab](lab/README.md), with the chapter's number graphed beside it.

## Layout

```
shop/
  SPEC.md              what an origin implements: routes, headers, sessions, counters, combining
  compose.yaml         origin + edge + console; `tests`, `load`, `traffic`, `metrics`, `tls` and `lab` profiles; the `cdn` network
  compose.filter.yaml  on top of compose.yaml: the Java origin with Frontcache inside, instead of the edge
  compose.cluster.yaml on top of compose.yaml: a second edge (chapter 22)
  .env.example         SHOP_LANG, FC_VERSION, ORIGIN_DELAY_MS, COMBINE, FC_API_KEY
  tutorial/            the chapters
  templates/           Mustache pages, fragments and partials, shared by every origin
  data/products.json   the catalogue: 4 categories x 24 products
  static/              CSS, a favicon, the render-stamp switch
  frontcache/conf/     the edge config, bind-mounted into the edge; the shop's changes are marked "Edge Supply"
  frontcache/fallbacks/  what the edge serves when the origin fails (conf/fallbacks.conf, chapter 9)
  frontcache/edge-2/   the second edge's frontcache.id (compose.cluster.yaml)
  metrics/             Prometheus's scrape config and the Grafana board (the metrics profile, chapter 20)
  nginx/               the TLS front door's site and certificate script (the tls profile, chapter 21)
  traffic/             the traffic simulator: k6 actors for the guard chapters and the flash sale
  lab/                 the demo in a browser (the lab profile): a page of buttons over the chapters' requests
  origins/<lang>/      an origin per language: node (the reference), python, go, rust, php, java
  tests/origin/        the origin contract, against :8000 - an origin is done when it passes
  tests/edge/          one file per tutorial chapter, against the edge
  tests/lab/           the lab's panels, each against what its chapter asserts
  tests/clean-start.hurl  run first: chaos off, circuit breakers closed
```

Product pictures are inline SVGs drawn from the product's colour and initials, so no image carries a licence.

## Settings

Copy `.env.example` to `.env` to change anything. All five values are also `compose.yaml`'s defaults.

- `SHOP_LANG` picks the origin implementation (`origins/<lang>`).
- `FC_VERSION` is the Frontcache release of the edge and the console. It is pinned to an exact version and moves
  at a Frontcache release.
- `ORIGIN_DELAY_MS` (default 150) is the cost of one simulated database query at the origin. It is what makes the
  cache visible on a laptop.
- `COMBINE` (default `on`) makes the pages ask the edge to combine their product cards into one origin request.
  `off` writes the same includes without it, for [chapter 7](tutorial/07-combining.md)'s comparison.
- `FC_API_KEY` must equal `front-cache.api-key` in `frontcache/conf/frontcache.properties`. It is `CHANGE_ME`, a
  placeholder: this stack is meant for a laptop, not for the internet.

The simulator has settings of its own (`DURATION`, `SHOPPERS`, `VIA`, `SALE`, `CHECK`), given per run: see
[traffic/README.md](traffic/README.md#settings).

The `cdn` network has a fixed subnet, `10.250.80.0/24`, because the edge's config names its range
(`front-cache.client-ip.trusted-proxies`). If `up` fails with *Pool overlaps with other one on this address space*, a
network of yours already uses it: change the subnet in `compose.yaml`, the edge's address there and in the `tests`
service, and `trusted-proxies`, together.

The edge config is a bind mount. After editing a rule, reload it without a restart, for example:

```bash
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=reload-bots'
```

The console's config screens write to the same files, so `git diff frontcache/conf` shows what was changed there.

## Tests

[Hurl](https://hurl.dev) files, run from a container against the running stack:

```bash
docker compose --profile tests run --rm tests                               # everything
docker compose --profile tests run --rm tests --test edge/chapter-05.hurl   # one file
```

- `tests/origin/` is the contract of [SPEC.md](SPEC.md), sent straight to the origin: every route's headers,
  the combine envelope (order, echo, one query), sessions, the counters and the chaos switch.
- `tests/edge/` holds one file per chapter, sent through the edge. Chapters 20-22 need the services their chapter
  starts, so the default run leaves them out; each file's header says how to run it. Each one flushes the edge's cache when it needs
  to, does what the chapter says and asserts the chapter's number. A guard chapter reaches the edge two ways:
  `{{edge}}`, as a client on the compose network, and `{{cdn}}`, from the CDN range the edge trusts, so the
  `X-Forwarded-For` it sends is believed (see [traffic/README.md](traffic/README.md#how-an-actor-gets-an-address-of-its-own)).
- `tests/lab/` drives [the lab](lab/README.md)'s buttons and checks that each panel shows what its chapter asserts.
  It needs the `lab` profile up, so the default run leaves it out too.

CI runs the whole suite, then the simulator with `CHECK=1` (`all`, then `sale`), against every origin, and against the
Java origin in filter mode (`compose.filter.yaml`). A last job brings everything up at once on the Node origin
(`compose.cluster.yaml`, the `metrics`, `tls` and `lab` profiles) and runs every file, chapters 20-22 and the lab included. In filter mode chapter 9 is left out: Frontcache 2.14.0 in a filter relays the
app's own 5xx to the visitor instead of serving the fallback, and the override file says so where it skips it.

The edge files share one cache and one set of origin counters, so the suite runs one file at a time. The whole suite
takes about a minute, most of it chapter 6 waiting for a 10-second TTL to run out and chapters 13 and 22 sending
searches until they are refused. A rate limit's counter outlives a test file (the window is a minute), so a test that needs one
sends until it is refused, and a second run straight after the first still passes.

The simulator checks itself too. `CHECK=1` asserts that each actor got what its chapter says, and exits non-zero
when one did not:

```bash
DURATION=20s CHECK=1 docker compose --profile traffic run --rm traffic all
```

`clean-start.hurl` runs first and undoes what a failed run may have left (chaos on, a circuit breaker open), and so does every chapter that uses them.

## Without Docker

Each origin is an ordinary app in its language, listening on `:8000`, and its README says how to run it natively.
The Node one, for example:

```bash
cd origins/node
npm ci
EDGE_URLS=http://localhost:9080 npm start          # :8000
```

For the edge, download a `frontcache-server` archive
([downloads](https://github.com/eternita/frontcache/blob/main/docs/downloads.md)), copy `frontcache/conf/*` over its
`FRONTCACHE_HOME/conf/`, and set `front-cache.origin-host=localhost` there. The edge is then on `:9080`. To run the
suite natively, call Hurl with
`--variable origin=http://localhost:8000 --variable edge=http://localhost:9080 --variable console=http://localhost:7080
--variable api_key=CHANGE_ME`, and the fallback pages need `frontcache/fallbacks/*` copied to `FRONTCACHE_HOME/fallbacks/`.
The guard chapters (11-18) and the simulator need a client the edge trusts and one it does not, which is what the two
networks of `compose.yaml` give them, so natively run the other files: `origin/*.hurl` and `edge/chapter-0*.hurl`,
`edge/chapter-10.hurl`.

## Status

Done: the spec, the shared templates and data, the edge config, the origins in Node, Python, Go, Rust, PHP and Java
(the Java one in both topologies), the caching chapters 0-10, the traffic simulator, the guard chapters 11-18 and the
operating chapters 19-23, all with their tests, which CI runs against every origin. Chapter 23's `delay:` and `pace:`
rules wait for Frontcache 2.15.0. Next comes a browser "lab" on `:8090` that runs the whole demo with buttons instead
of a terminal.
