# Edge Supply - the tutorial

Short chapters, one idea each, on the store in this directory. Every chapter has the same shape:

- **What you will see** - the behaviour, in a sentence or two.
- **Do this** - commands to paste, against the running stack.
- **Watch this number** - the number that proves it, almost always from the origin's own counters.
- **Why** - what the edge did, and the header or config line that made it do so.

Each chapter has a test, `tests/edge/chapter-NN.hurl`, that does what the chapter says and asserts its number. CI
runs them all, so a chapter that stops being true fails the build.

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

The guard chapters (11-18: rejecting, redirecting and rate-limiting traffic, with a traffic simulator) and the
operating chapters (19-23: the console, metrics, a TLS front door, two edges, a flash sale) come next.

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

To run one chapter's test: `docker compose --profile tests run --rm tests --test edge/chapter-06.hurl`.
