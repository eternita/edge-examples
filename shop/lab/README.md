# The lab: the tutorial's demo in a browser

One page that runs the demo with no terminal: for a screen-share, a talk, or a first look before the
[tutorial](../tutorial/README.md).

```bash
cd shop
docker compose --profile lab up -d --wait
```

Then open http://localhost:8090 (bound to 127.0.0.1, like the console: the lab can break the origin on purpose).

| panel | what it does | the chapters it stands in for |
|---|---|---|
| **Request** | sends one request through the edge as a browser, as Googlebot, as an impostor (Chrome's User-Agent without `Sec-Fetch-*`) or as a script, signed in or not. It shows the status, the time, the edge's trace a line per fragment (from the cache, from the origin, or personal and never cached), what the page shows (greeting, cart badge, promo, spec table) and the `x-frontcache-*` headers. A redirect is shown, not followed: **follow** asks for its target | [1](../tutorial/01-origin-decides.md)-[4](../tutorial/04-visitor-types.md), [12](../tutorial/12-account-gate.md), [15](../tutorial/15-impostors.md) |
| **Invalidate** | changes a product's price through `/admin/price`. It asks for the product's page, its category, the home page and a neighbour first, so they are cached, then changes the price and asks again: only that product's fragments come back fresh | [5](../tutorial/05-invalidation.md) |
| **Origin** | switches `/origin/chaos` between `ok`, `slow`, `error` and `down`, optionally under one path only, and shows whether the edge's circuit breakers are open | [6](../tutorial/06-soft-refresh.md), [9](../tutorial/09-failures.md) |
| **Actors** | starts and stops each of the simulator's actors, through the CDN or directly, with their answers counted live by status; and the flash sale, every actor at once with the merchant marking a category down | [11](../tutorial/11-exemptions-dry-run.md)-[18](../tutorial/18-challenge.md), [23](../tutorial/23-flash-sale.md) |
| **Numbers** | polls the origin's `/origin/stats` and the edge's `/fc-metrics` every second: requests per second at the edge and at the origin, the share of cache reads served from the cache, what the guard refused, and the origin's count per route. Two buttons empty the edge's cache and zero the origin's counters | every chapter's "the number" |

## It adds nothing of its own

Every button is a request a chapter already makes, and [`tests/lab/lab.hurl`](../tests/lab/lab.hurl) checks that each
panel shows what its chapter's test asserts. So the suite stays the one oracle, and the lab is the same whatever
`SHOP_LANG` is: it only talks HTTP.

- **Requests** go to the edge over the compose network (`edge-direct`), as the tests' `{{edge}}` does. The edge sees
  the lab container's private address, which is in [`conf/admins.txt`](../frontcache/conf/admins.txt), so the price
  change passes `admin-office` (chapter 17) as a request from the office would. That address has rate limits of its
  own: twenty pages a minute as an impostor (chapter 15), ten sign-ins a minute.
- **The signed-in shopper** is one session cookie the lab keeps, set by the store's own `POST /login` and dropped by
  its `POST /logout`. A sign-in sent from the Request panel sets it too.
- **The actors** are [`traffic/actors.js`](../traffic/actors.js), mounted read-only, run by the k6 binary in the lab's
  image: one process per actor, started by its button and stopped with `SIGINT`. That is what Ctrl-C does to
  `docker compose run traffic`, so a stopped actor prints the same table, shown under the panel, and a stopped sale
  runs its teardown and puts the list prices back. (k6 2.x cannot pause a running scenario, so a process per run is
  the way to switch one on and off.) Each one's live counts come from k6's REST API on 127.0.0.1 inside the
  container. The lab is on the `cdn` network for them, as the `traffic` service is. It never gets the Docker socket.

`docker compose stop lab` (or `down`) stops every running actor the same way first, so a sale ends with its prices
put back.

## Changing it

[`server.js`](server.js) is plain Node with no dependencies, and [`public/`](public/) is a static page and a script
with no build step. A behaviour change belongs in a chapter and its test first; the lab then only shows it. The image's
k6 is the `traffic` service's, named in the [`Dockerfile`](Dockerfile); the two move together.

```bash
docker compose --profile lab up -d --build --wait lab                       # after an edit
docker compose --profile lab --profile tests run --rm tests --test lab/lab.hurl
```
