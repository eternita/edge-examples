# 5. Invalidation by tag

**What you will see:** product 1 is on its own page, in the Tools grid and on the home page. Change its price at the
origin and all three show the new price at once, while every other cached page stays as it was.

## Do this

Warm the three pages and a neighbour, with render stamps on in a browser or with curl:

```bash
for u in /p/1 /c/tools / /p/2; do curl -s -o /dev/null http://localhost:8080$u; done
```

Change the price. The origin's admin route sets it and tells the edge:

```bash
curl -s -d 'id=1&price=22.75' http://localhost:8080/admin/price
```

```json
{"id":1,"price":"22.75","tag":"product-1","edges":[{"url":"http://edge:9080","ok":true,"status":200}]}
```

Reload `/p/1`, `/c/tools` and `/`: each shows `$22.75`. On `/c/tools` only card 1 has a new stamp. `/p/2` has not
changed.

## Watch this number

```bash
curl -s -X POST http://localhost:8000/origin/stats/reset
for u in /p/1 /c/tools / /p/2; do curl -s -o /dev/null http://localhost:8080$u; done
curl -s http://localhost:8000/origin/stats
```

After the price change: `"GET /p/{id}": 1` (product 1's page) and `"GET /fragments/product-card": 1` (its card, which
the grid and the home page share). There is no `GET /c/{category}` and no `GET /`: both pages came from the cache,
with the fresh card spliced in.

Put the price back with `curl -s -d 'id=1&price=88.19' http://localhost:8080/admin/price`.

## Why

Every fragment that shows a product's price is tagged with it: the page, the card and the spec table all send
`x-frontcache-component-tags: product-1`. The origin's `/admin/price` changes the price and then calls the edge's
management API once:

```
GET http://edge:9080/frontcache-io?action=invalidate&filter=product-1
Authorization: Bearer CHANGE_ME
```

The grid and the home page are not tagged `product-1`, and do not need to be. They include the card rather than print
the price, so dropping the card is enough. That is the payoff of cutting a page along the lines of the data it shows.

The console's **Invalidate** screen makes the same call. `filter` also takes a regular expression over URLs, and `*`
empties the cache, which is how every chapter starts.

**Read more:** [cache-concept.md §9, Invalidation and management](https://github.com/eternita/frontcache/blob/main/docs/cache-concept.md#9-invalidation-and-management).

**Checked by** [`tests/edge/chapter-05.hurl`](../tests/edge/chapter-05.hurl).
