# Edge Supply - the origin specification

Edge Supply is one store with an origin in several languages. This file is what each of them implements. The markup
(`templates/`), the catalogue (`data/products.json`), the static files (`static/`) and the edge config
(`frontcache/conf/`) are shared, so an origin owns only its routing, its headers, the session and cart, the combine
handler and the instrumentation. Everything else is out of its hands, and that is what stops six implementations
from drifting into six stores.

**The definition of done is `tests/origin/`.** An origin conforms when that suite passes against it on `:8000`
(see [README.md](README.md#tests)). Where this file and the suite disagree, the suite is right and this file has a
bug. [`origins/node/`](origins/node/) is the reference implementation: when the spec is unclear, it shows the intended
behaviour.

## 1. Stack

Use the most common minimal stack for the language, not the cleverest one. A reader should recognise their own app in
it. Each origin is a directory `origins/<lang>/` with a `Dockerfile` built with `shop/` as its context, so it can
copy `templates/`, `data/` and `static/`. It needs a `HEALTHCHECK` on `/health`, and its README covers running it
natively.

## 2. Configuration

| env var | default | meaning |
|---|---|---|
| `PORT` | `8000` | the port to listen on |
| `SHOP_ROOT` | the `shop/` directory | where `templates/`, `data/` and `static/` are |
| `ORIGIN_DELAY_MS` | `150` | the cost of one "database query" (§6.1) |
| `EDGE_URLS` | `http://edge:9080` | comma-separated edge base URLs, each one invalidated by `/admin/price` (§8) |
| `FC_API_KEY` | `CHANGE_ME` | sent as `Authorization: Bearer <key>` to the edges' management API |
| `COMBINE` | `on` | `off` leaves `combine="true"` out of the pages' product-card includes (§7), for chapter 7's comparison |

The origin reports its language as the lower-case directory name (`node`, `python`, `go`, ...), both in render
stamps and in `/origin/stats`.

## 3. Templates and data

Templates are [Mustache](https://mustache.github.io/mustache.5.html), logic-less, rendered with the library's default
HTML escaping. A template is named by its path under `templates/` without `.mustache`:

- `pages/<name>` and `fragments/<name>` are rendered by the routes below.
- `partials/<name>` is reached as `{{> name}}` from any template. A route never renders a partial directly.

**Every template's view gets `rendered`**: the render stamp, `HH:MM:SS.mmm by <lang>`, in UTC, taken when the route
renders it. Every page view also gets `title` (for `<title>`), `beaconPage` (the `page` of its beacon include:
`home`, `category-<slug>`, `product-<id>`, `search`, `login`, `account`, `cart`, `checkout`, `not-found`) and
`combine` (`true` unless `COMBINE=off`).

`data/products.json` holds `categories` (`slug`, `name`, `color`) and 96 `products` (`id`, `category`, `name`,
`price`, `stock`, `color`, `specs` {`material`, `weight`, `warranty`, `sku`}). `price` is a string with two decimals.
Load the file at startup and keep the products in memory. A price changed by `/admin/price` lives until restart.

A **product view** is `id`, `name`, `price`, `color`, `category`, and `initials`: the first letter of each word of
the name, the first two, upper case (`Ridge Screwdriver Set` → `RS`).

## 4. Routes

Every response of a route below carries `x-frontcache-component-maxage` with the exact value given, **including
`0`**. A route with tags carries `x-frontcache-component-tags`, and `/p/{id}` and `/fragments/stock` also carry
`x-frontcache-component-refresh: soft`. HTML is `text/html; charset=utf-8`. An unknown category or product, any
unknown path, and a known path asked with a method it does not take (`POST /`, `GET /admin/price`), answers `404`
with `pages/not-found` and maxage `0` - never a framework's own `405`.

| method, route | template, view | maxage | tags |
|---|---|---|---|
| `GET /` | `pages/home`: `featured` = the first two products of each category, in file order, as `{id}`; `categories` | `10m` | `home` |
| `GET /c/{category}` | `pages/category`: `name`, `count`, `products` = the category's products as `{id}` | `bot:1d, guest:10m` | `category-{category}` |
| `GET /p/{id}` | `pages/product`: the product view, `categoryName` | `bot:30d, guest:1h` | `product-{id}` |
| `GET /search?q=` | `pages/search`: `q` (trimmed, at most 100 chars), `hasQuery`, `count`, `results` = up to 24 products whose name contains `q`, case-insensitive, as `{id}`. **Sleeps 800 ms** before answering | `0` | |
| `GET /fragments/header` | `fragments/header`: `categories` | `1d` | `layout` |
| `GET /fragments/greeting` | `fragments/greeting`: `signedIn`, `name` | `0` | |
| `GET /fragments/cart-badge` | `fragments/cart-badge`: `count` = the cart's total quantity, `0` without a session | `0` | |
| `GET /fragments/product-card?id=` | `fragments/product-card`: the product view; **combinable** (§7) | `1h` | `product-{id}` |
| `GET /fragments/stock?id=` | `fragments/stock`: `stock`, `out` (= 0), `low` (1-5), `plenty` (> 5) | `10s` | `stock-{id}` |
| `GET /fragments/specs?id=` | `fragments/specs`: `name`, `price`, and `material`, `weight`, `warranty`, `sku` | `30d` | `product-{id}` |
| `GET /fragments/promo` | `fragments/promo` | `1d` | `promo` |
| `GET /fragments/beacon?page=` | an empty `text/plain` body; counts a beacon (§6.1) | `0` | |
| `GET /login?return=` | `pages/login`: `returnTo` = the safe return (§5), default `/account` | `0` | |
| `POST /login` | §5 | `0` | |
| `POST /logout` | §5 | `0` | |
| `GET /account` | `pages/account`: `name`, `hasOrders`, `orders` (§5); without a session `302` to `/login?return=%2Faccount` | `0` | |
| `GET /cart` | `pages/cart`: `empty`, `items` {`id`, `name`, `qty`, `price`, `lineTotal`}, `total` | `0` | |
| `POST /cart/add` | §5 | `0` | |
| `GET /checkout` | `303` to `/cart` | `0` | |
| `POST /checkout` | §5; `pages/checkout`: `number`, `total` | `0` | |
| `POST /admin/price` | §8 | `0` | |
| `GET /robots.txt` | `text/plain`: `User-agent: *` and `Disallow: /no-crawl/`, one per line | `1d` | |
| `GET /static/*` | the file under `static/` | `30d` | |
| `GET /health` | `ok` | none | |
| `/origin/*` | §6 | none | |

`/fragments/product-card`, `/stock` and `/specs` with an unknown id answer `404`, `text/plain`, maxage `0`.

Money is computed in cents and printed with two decimals: `lineTotal` = price × qty, and `total` is their sum.

## 5. Sessions and the cart

The sign-in is a demo and says so: any non-empty name, no password, sessions in memory.

- The session cookie is **`shop_session`**: a random id (at least 128 bits, hex), `Path=/; HttpOnly; SameSite=Lax`.
  The edge sees only whether it is present (`bots.conf`'s `customer` rule). Only the origin reads its value.
- `POST /login` (form: `name`, `return`): trim `name` to at most 40 chars. If it is empty, answer `400` with
  `pages/login` and an `error`. Otherwise create a session `{name, cart, orders}`, set the cookie and `303` to the
  safe return.
- **The safe return** is `return` when it starts with `/` but not `//` or `/\`, and otherwise the default (`/account`
  for login, `/cart` for the cart). The origin never redirects off the site.
- `POST /logout`: drop the session, expire the cookie, `303` to `/`.
- `POST /cart/add` (form: `id`, `return`): `400` for an unknown product. Without a session, create one named
  `guest` and set the cookie. Add one of the product and `303` to the safe return.
- `POST /checkout`: with an empty cart (or no session), `303` to `/cart`. Otherwise record the order
  `{number, items, total}` (`number` = 1000 + the session's order count, `items` = total quantity), empty the cart and
  answer `200` with `pages/checkout`.
- Redirect `Location`s are relative paths. The edge rewrites them onto the public host and port
  (`front-cache.http-port`).

## 6. Instrumentation

The tutorial reads its numbers here, on the origin's own port. The edge answers `404` for `/origin/*` (a guard
rule), so a visitor never sees it.

### 6.1 `GET /origin/stats`

```json
{
  "lang": "node",
  "since": "2026-12-04T17:41:54.414Z",
  "requests": { "GET /": 1, "GET /p/{id}": 2, "POST /login": 1, "GET /fragments/product-card": 1 },
  "queries": 3,
  "combine": { "batches": 1, "parts": 24 },
  "beacons": 5,
  "chaos": { "mode": "ok", "ms": 0, "path": "/" }
}
```

- `requests` counts every request a route of §4 received, keyed `"<METHOD> <route>"`, with the route written as in
  §4's table (`/c/{category}`, `/p/{id}`, `/static/*`). A request no route matches counts as `* (not found)`. A key
  appears only once it has been counted. `/health` and `/origin/*` are never counted, and a combined request counts
  once.
- `queries` counts "database queries". **A route that reads the catalogue runs exactly one**, however many products
  it reads, and each costs `ORIGIN_DELAY_MS` (except `/search`'s, whose cost is its 800 ms sleep): `/`, `/c/{category}`, `/p/{id}`, `/search`, `/fragments/product-card` (one
  per request, combined or not), `/stock`, `/specs`, a non-empty `/cart`, `POST /checkout` and `POST /admin/price`.
  The header, greeting, cart badge, promo and beacon run none.
- `combine.batches` and `combine.parts` count the combined requests and their members.
- `beacons` counts `/fragments/beacon` requests.
- `since` is when the counters were last zeroed (ISO 8601, UTC).

`POST /origin/stats/reset` zeroes the counters and answers the same shape.

### 6.2 `POST /origin/chaos`

Body `{"mode": "ok" | "slow" | "error" | "down", "ms": 3000, "path": "/fragments/stock"}`, `application/json`. It
answers the new state `{"mode", "ms", "path"}`, and `400` for an unknown mode or a `path` that does not start with
`/`. `ms` matters only for `slow`, where it defaults to 3000; it is `0` otherwise. `path` is a prefix of the request
path and defaults to `/`: only requests whose path starts with it are subject to chaos, so a chapter can slow down one
fragment and leave the rest of the page alone. `GET /origin/chaos` answers the current state.

| mode | every route of §4 under `path` then... |
|---|---|
| `ok` | behaves normally |
| `slow` | waits `ms` before handling the request |
| `error` | answers `500`, `text/plain` |
| `down` | closes the connection without answering |

`/health` and `/origin/*` are never subject to chaos, so the container stays healthy and the switch can be turned
back. Neither are `/static/*` and the not-found page.

## 7. Include combining

`/fragments/product-card` implements the combine contract of Frontcache's
[include-combining.md](https://github.com/eternita/frontcache/blob/main/docs/include-combining.md) §4-§5. A request
carrying `fc-combine` is a combined request. The pages that show cards (`/`, `/c/{category}`, `/search`) ask for it
with `combine="true"` on each card's include, unless `COMBINE=off` (§2): then they write the same includes without
it, and the edge fetches the cards one by one.

1. `fc-combine` must be `1` and `fc-parts` an integer `n` from 1 to 100, with every `fc-part-0` ... `fc-part-{n-1}`
   present. Otherwise answer `400`.
2. Each `fc-part-i` is a member's own query string (`id=7`). Parse the ids and run **one** query for all of them
   (§6.1). One query is the point of the feature: a loop over the single-card code would pass every other test and
   defeat it, and `tests/origin/combine.hurl` checks `queries` for exactly that.
3. Answer `200`, `application/json; charset=utf-8`, with `x-frontcache-combine: 1` and
   `{"v": 1, "parts": [...]}`. `parts[i]` answers `fc-part-i` **in request order** and carries `q` (the member's
   query string, echoed), `status`, `headers` (`Content-Type`, `x-frontcache-component-maxage`,
   `x-frontcache-component-tags`, each as a one-element array) and `body` (the card's HTML). A missing product
   is `{"q", "status": 404, "headers": {}, "body": ""}`.
4. The envelope itself carries no `x-frontcache-component-*` header.

## 8. Origin-driven invalidation

`POST /admin/price` (form or JSON: `id`, `price`), where `price` is digits with at most two decimals:

1. Answer `400` (JSON `{"error"}`) for an unknown product or a malformed price.
2. Run one query, then set the product's price, normalised to two decimals (`19.5` → `19.50`).
3. For every edge in `EDGE_URLS`, call
   `GET <edge>/frontcache-io?action=invalidate&filter=product-<id>` with `Authorization: Bearer <FC_API_KEY>`, with a
   timeout of 5 s.
4. Answer `200` with `{"id", "price", "tag": "product-<id>", "edges": [{"url", "ok", "status" | "error"}]}`. An edge
   that failed does not fail the request: the price did change.

The tag reaches every fragment that shows the price: the product page, its card wherever a grid includes it, and its
spec table. The home page and category pages are never invalidated, because they include the cards rather than
print prices.

The origin does not check who is calling. The edge restricts `/admin/` by client address (chapter 17).
