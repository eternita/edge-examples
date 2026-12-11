# Edge Supply - the tutorial

Short chapters, one idea each, on the store in this directory. Every chapter has the same shape:

- **What you will see** - the behaviour, in a sentence or two.
- **Do this** - commands to paste, against the running stack.
- **Watch this number** - the number that proves it, almost always from the origin's own counters.
- **Why** - what the edge did, and the header or config line that made it do so.

Each chapter has a test, `tests/edge/chapter-NN.hurl`, that does what the chapter says and asserts its number. CI
runs them all, and the traffic simulator with its expectations, so a chapter that stops being true fails the build.

## Caching

| # | chapter | the number |
|---|---|---|
| 0 | [Start](00-start.md) | |
| 1 | [Nothing is cached until the origin says so](01-origin-decides.md) | origin renders: 2 for `/cart`, 1 for `/` |
| 2 | [A personalised page, mostly cached](02-personalised-page.md) | per page view, 2 origin requests and 0 queries |
| 3 | [Bots get a different page](03-bots.md) | one page render for browsers and bots; spec renders only for bots |
| 4 | [Visitor types](04-visitor-types.md) | the promo is gone for signed-in customers, from the same cache entry |
| 5 | [Invalidation by tag](05-invalidation.md) | one call: 1 page and 1 card re-rendered, 3 pages show the new price |
| 6 | [Serve stale while revalidating](06-soft-refresh.md) | a 3-second origin, 7 visitors, 0 of them waiting, 1 refresh |
| 7 | [Include combining](07-combining.md) | 24 cold cards: 1 origin request and 1 query, against 24 and 24 |
| 8 | [Async includes](08-async.md) | every view counted at the origin, cached or not; no page waits for it |
| 9 | [When the origin fails](09-failures.md) | cached pages keep working; the breaker stops the edge asking after ~50 failures |
| 10 | [What it buys](10-what-it-buys.md) | throughput and p99 at the origin and at the edge, side by side |

## Guard

The guard is a list of rules the edge checks before the cache and the origin
([`guard-rules.conf`](../frontcache/conf/guard-rules.conf)): reject, redirect or let through, by what a request is or
how often its address sends one. These chapters run the **traffic simulator**, k6 playing named clients (shoppers, a
crawler, a scraper, a search flood, a credential stuffer, a scanner, an impostor), each from an address of its own:

```bash
docker compose --profile traffic run --rm traffic shoppers search-flood     # or: all
```

It prints what each actor got back. [`traffic/README.md`](../traffic/README.md) has the actors and the settings.

| # | chapter | the number |
|---|---|---|
| 11 | [Exemptions first, dry-run always](11-exemptions-dry-run.md) | a scanner by address: the rule's Hits, 0 origin renders |
| 12 | [Logged-out visitors never reach /account](12-account-gate.md) | origin renders of `/account` without a session: 0 |
| 13 | [One loud client](13-one-loud-client.md) | 10 searches a minute reach the origin; shoppers refused: 19 when the edge trusts no proxy, 0 when it does |
| 14 | [Credential stuffing](14-credential-stuffing.md) | 10 sign-ins a minute per address, each refusal held 3 s; the form and other customers untouched |
| 15 | [Things that claim to be a browser](15-impostors.md) | the `impostor` type's Hits; 20 pages a minute each |
| 16 | [A honeypot](16-honeypot.md) | `honeypot#<address>` names the scraper, not the proxy; the origin is never asked |
| 17 | [Admin by address](17-admin-by-address.md) | `/admin/` from the internet: 403, 0 at the origin |
| 18 | [Hand off to a challenge](18-challenge.md) | no provider on this node, so the `else` answers, and says why |

## Operating it

Running the edge rather than configuring it: watching it, measuring it, putting TLS and a second node in front, and
a sale with everything at once. Three of these start services `up` leaves out, and their tests need them up:

```bash
docker compose --profile metrics up -d --wait                          # 20: Prometheus :9090, Grafana :3000
docker compose --profile tls up -d --wait                              # 21: nginx on https://localhost:8443
export COMPOSE_FILE=compose.yaml:compose.cluster.yaml; docker compose up -d --wait   # 22: a second edge on :8081
```

| # | chapter | the number |
|---|---|---|
| 19 | [The console](19-console.md) | a rule saved through `set-config`: refusing on the next request, no restart |
| 20 | [Metrics and logs](20-metrics-and-logs.md) | pages by visitor type on a Grafana board; the four logs and what each answers |
| 21 | [A front door](21-front-door.md) | the redirect's port: 9080 never, 8080 without the door, 8443 through it |
| 22 | [Two edges](22-two-edges.md) | one price change, two edges fresh, one render at each; a rate limit per node |
| 23 | [Flash sale](23-flash-sale.md) | every actor at once: no shopper refused, 93% of their pages from the cache |

## Before you start

Bring the stack up as [chapter 0](00-start.md) says. The commands assume a shell in `shop/` and use `curl`.
`jq` is optional and makes the JSON readable: add `| jq` to any `/origin/stats` call.

Three commands come back in almost every chapter:

```bash
# empty the edge's cache (the management API, with the placeholder key from .env.example)
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=invalidate&filter=*'
```
```bash
# zero the origin's counters, and read them
curl -s -X POST http://localhost:8000/origin/stats/reset
curl -s http://localhost:8000/origin/stats
```
```bash
# what the edge did for one page: a line per fragment, from-cache or dynamic (from the origin)
curl -s -D- -o /dev/null http://localhost:8080/ | grep trace-request
```

A trace line reads `success sync from-cache 1 447 "http://localhost:8080/fragments/header" edge-supply-1 guest ...`:
the outcome, what was fetched (`toplevel` for the page, `sync` for an include, `include-combined`), where it came from, the time in
ms, its size in bytes, the URL, the node, and the visitor's client type. The numbers after `x-frontcache-trace-request.`
are the fragment's position: `0` is the page, `1.3` its fourth include.

**Render stamps** are the other way to see it. Tick *show render stamps* in the footer: every fragment then says when,
and by which origin language, it was rendered. A stamp that stays put across reloads is a cached fragment.

The guard chapters read the edge's logs too. They are in the container:

```bash
# one line per request a guard rule answered; its reason column names the rule, and the address it counted
docker compose exec edge tail /opt/frontcache-server/FRONTCACHE_HOME/logs/frontcache-failed-requests.log
```

To run one chapter's test: `docker compose --profile tests run --rm tests --test edge/chapter-06.hurl`.

**The lab** ([`lab/`](../lab/README.md), `docker compose --profile lab up -d --wait`, then http://localhost:8090) has a
button for most chapters' requests, the simulator's actors included, and graphs the numbers they end on. It makes no
request a chapter does not, so it is a way to show the tutorial, not a second one.
