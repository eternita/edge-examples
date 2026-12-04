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

## What to try

Read the trace headers the edge adds to every response (`front-cache.log-to-headers=true`): one line per fragment,
saying whether it came `from-cache` or from the origin (`dynamic`).

```bash
curl -s -D- -o /dev/null http://localhost:8080/ | grep trace-request
```

Then read the origin's counters, which every chapter ends on:

```bash
curl -s http://localhost:8000/origin/stats
```

The tutorial's first five chapters, each checked by a file in [tests/edge/](tests/edge/):

| # | chapter | try | the number |
|---|---|---|---|
| 1 | Nothing is cached until the origin says so | request `/cart` and `/` twice each | origin renders: 2 for `/cart`, 1 for `/` |
| 2 | A personalised page, mostly cached | sign in, add to the cart, reload | per view, the origin renders the greeting and the cart badge, nothing else |
| 3 | Bots get a different page | `curl -A Googlebot http://localhost:8080/p/5` | one cache entry for both; only the bot's page has the spec table, and only bots pay for it |
| 4 | Visitor types | sign in and the promo disappears | `@type customer` in `bots.conf`, `client="!customer"` in the page |
| 5 | Invalidation by tag | change a price (below) | one call refreshes the product page, its card in the grid and on the home page |

```bash
curl -s -d 'id=1&price=9.99' http://localhost:8080/admin/price
```

The rest of the tutorial (stale-while-revalidate, include combining, async includes, failures, load, then the guard
chapters with a traffic simulator) is being written. [The plan](#status) says what is next.

## Layout

```
shop/
  SPEC.md              what an origin implements: routes, headers, sessions, counters, combining
  compose.yaml         origin + edge + console; tests under the `tests` profile
  .env.example         SHOP_LANG, FC_VERSION, ORIGIN_DELAY_MS, FC_API_KEY
  templates/           Mustache pages, fragments and partials, shared by every origin
  data/products.json   the catalogue: 4 categories x 24 products
  static/              CSS, a favicon, the render-stamp switch
  frontcache/conf/     the edge config, bind-mounted into the edge; the shop's changes are marked "Edge Supply"
  origins/node/        the Node origin (Express 5) - the reference implementation
  tests/origin/        the origin contract, against :8000 - an origin is done when it passes
  tests/edge/          one file per tutorial chapter, against the edge
```

Product pictures are inline SVGs drawn from the product's colour and initials, so no image carries a licence.

## Settings

Copy `.env.example` to `.env` to change anything. All four values are also `compose.yaml`'s defaults.

- `SHOP_LANG` picks the origin implementation (`origins/<lang>`).
- `FC_VERSION` is the Frontcache release of the edge and the console. It is pinned to an exact version and moves
  at a Frontcache release.
- `ORIGIN_DELAY_MS` (default 150) is the cost of one simulated database query at the origin. It is what makes the
  cache visible on a laptop.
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

The edge files share one cache and one set of origin counters, so the suite runs one file at a time.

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
`--variable origin=http://localhost:8000 --variable edge=http://localhost:9080 --variable api_key=CHANGE_ME`.

## Status

This is the first step of the plan: the spec, the shared templates and data, the edge config, the Node origin, and
tests for chapters 1-5. Next come the remaining caching chapters, the traffic simulator and the guard chapters,
the other origin languages, and a browser "lab" on `:8090` that runs the whole demo with buttons instead of a
terminal.
