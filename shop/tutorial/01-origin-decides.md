# 1. Nothing is cached until the origin says so

**What you will see:** the edge caches the home page and not the cart, and it never had a rule saying so. The origin
said it, in a response header.

## Do this

```bash
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=invalidate&filter=*'
curl -s -X POST http://localhost:8000/origin/stats/reset

curl -s -D- -o /dev/null http://localhost:8080/cart | grep -E 'maxage|trace-request.0:'
curl -s -D- -o /dev/null http://localhost:8080/cart | grep -E 'maxage|trace-request.0:'
curl -s -D- -o /dev/null http://localhost:8080/     | grep -E 'maxage|trace-request.0:'
curl -s -D- -o /dev/null http://localhost:8080/     | grep -E 'maxage|trace-request.0:'
```

The cart says `x-frontcache-component-maxage: 0` and is `toplevel dynamic` both times. The home page says `10m`: the
first request is `dynamic`, the second `from-cache`.

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

`"GET /cart": 2`, `"GET /": 1`. Two cart renders, one home page render.

## Why

Every response of the origin carries `x-frontcache-component-maxage`, and the default is `0`: an origin that says
nothing gets a pass-through. Cacheability is a property of the response, decided by the code that knows what the
response is, and not a list of URL rules kept in the cache. [SPEC.md §4](../SPEC.md#4-routes) is the whole list for
this store.

The origin's own counters are never reachable through the edge: `curl -i http://localhost:8080/origin/stats` is a
`404`, from a guard rule in `guard-rules.conf` (the guard chapters come later).

**Read more:** [cache-concept.md §5, The origin is in charge of caching](https://github.com/eternita/frontcache/blob/main/docs/cache-concept.md#5-the-origin-is-in-charge-of-caching).

**Checked by** [`tests/edge/chapter-01.hurl`](../tests/edge/chapter-01.hurl).
