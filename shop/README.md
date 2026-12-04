# Edge Supply

A small demo store with [Frontcache](https://github.com/eternita/frontcache) in front of it, and a tutorial for its
caching and its guard built on the store. Each page is cut into fragments with their own TTLs and tags. Bots get the
SEO version, signed-in customers stop seeing the sign-up offer, and a price change refreshes exactly the fragments
that show it.

The store is defined once, in [SPEC.md](SPEC.md), and the origin is meant to exist in several languages. **Node** is
the first and the reference. Python, Go, Rust, Java and PHP follow. Changing the language changes nothing else: the
edge, its config, the templates and the tests are the same for all of them.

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

The first `up` builds the origin image, which takes about a minute. `docker compose down -v` removes everything,
including the edge's cache.

To see fragment caching, tick **show render stamps** in the footer. Every fragment then shows when, and by which
origin language, it was rendered. Reload: the header's stamp stays put, the cart badge's changes on every view, and
the stock line changes every 10 seconds.

## The tutorial

[tutorial/](tutorial/README.md) is eleven short chapters on this store. Each one is a scenario to try, a number to
watch and an explanation, and each has a test in [tests/edge/](tests/edge/) that checks the chapter is still true.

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

The fastest look is the trace headers the edge adds to every response (`front-cache.log-to-headers=true`), one line
per fragment, saying whether it came `from-cache` or from the origin (`dynamic`), and the origin's counters, which
every chapter ends on:

```bash
curl -s -D- -o /dev/null http://localhost:8080/ | grep trace-request
curl -s http://localhost:8000/origin/stats
```

## Layout

```
shop/
  SPEC.md              what an origin implements: routes, headers, sessions, counters, combining
  compose.yaml         origin + edge + console; `tests` and `load` profiles
  .env.example         SHOP_LANG, FC_VERSION, ORIGIN_DELAY_MS, COMBINE, FC_API_KEY
  tutorial/            the chapters
  templates/           Mustache pages, fragments and partials, shared by every origin
  data/products.json   the catalogue: 4 categories x 24 products
  static/              CSS, a favicon, the render-stamp switch
  frontcache/conf/     the edge config, bind-mounted into the edge; the shop's changes are marked "Edge Supply"
  frontcache/fallbacks/  what the edge serves when the origin fails (conf/fallbacks.conf, chapter 9)
  origins/node/        the Node origin (Express 5) - the reference implementation
  tests/origin/        the origin contract, against :8000 - an origin is done when it passes
  tests/edge/          one file per tutorial chapter, against the edge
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
- `tests/edge/` holds one file per chapter, sent through the edge. Each one flushes the edge's cache, does what the
  chapter says and asserts the chapter's number.

The edge files share one cache and one set of origin counters, so the suite runs one file at a time. The whole suite
takes about 30 seconds, most of it chapter 6 waiting for a 10-second TTL to run out. `clean-start.hurl` runs first and
undoes what a failed run may have left (chaos on, a circuit breaker open), and so does every chapter that uses them.

## Without Docker

The origin is a plain Node app:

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

## Status

Done: the spec, the shared templates and data, the edge config, the Node origin, and the caching chapters 0-10 with
their tests. Next come the traffic simulator and the guard chapters (11-18), the other origin languages, and a
browser "lab" on `:8090` that runs the whole demo with buttons instead of a terminal.
