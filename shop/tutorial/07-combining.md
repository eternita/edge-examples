# 7. Include combining

**What you will see:** a category page includes 24 product cards. With the cache cold, that is 24 origin requests,
and 24 database queries for an origin that would have read all 24 products in one. With combining, the edge asks for
all of them in **one** request, the origin answers with **one** query, and each card is still cached on its own.

## Do this

```bash
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=invalidate&filter=*'
curl -s -X POST http://localhost:8000/origin/stats/reset
curl -s -D- -o /dev/null http://localhost:8080/c/camping | grep -E 'trace-request.1.c0|trace-request.1.1[0-9]:' | cut -c1-160
```

One line is the batch: `include-combined dynamic ... product-card?fc-combine=1&fc-parts=24&fc-part-0=id%3D25...`.
The 24 card lines say `include-combined` too, each with the batch's time.

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

`"GET /fragments/product-card": 1`, `"combine": {"batches": 1, "parts": 24}`, and `"queries": 2`: one for the page and
one for all 24 cards.

Now turn it off and compare. `COMBINE=off` makes the origin write the same includes without `combine="true"`:

```bash
COMBINE=off docker compose up -d --wait origin
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=invalidate&filter=*'
curl -s -X POST http://localhost:8000/origin/stats/reset
curl -s -o /dev/null http://localhost:8080/c/camping
curl -s http://localhost:8000/origin/stats
docker compose up -d --wait origin                                   # back on
```

`"GET /fragments/product-card": 24`, `"queries": 25`. The page takes about as long either way, because the edge
fetches the 24 cards in parallel. What combining saves is the origin's work, 24 queries against 1, and that is the
cost that grows with traffic.

## Why

Each card's include asks for it:

```html
<fc:include url="/fragments/product-card?id=25" combine="true"/>
```

The edge looks each card up in the cache first. The ones that **missed** are sent as one request to the card's own
URL, `?fc-combine=1&fc-parts=N&fc-part-0=id%3D25&...`. The origin answers a JSON envelope with one part per card, in
order, each with its own headers, and the edge caches every part under the key the card would have had on its own.
So a warm grid with two new cards sends a batch of two, and a single missing card is fetched the ordinary way.

It is opt-in twice: in the markup, and at the origin, which must implement the handler. An origin with the attribute
but no handler still renders correctly. The edge notices the missing `x-frontcache-combine: 1` header, fetches the
cards one by one, and gains nothing. [SPEC.md §7](../SPEC.md#7-include-combining) is the contract every origin
language implements; the one thing a handler must not do is answer the batch with a loop over the single-card code,
which `tests/origin/combine.hurl` catches by counting queries.

`COMBINE=off` is this demo's switch, at the origin. On a real site the edge has a kill switch,
`front-cache.include-processor.impl.concurrent.combine=false` in `frontcache.properties`.

**Read more:** [include-combining.md](https://github.com/eternita/frontcache/blob/main/docs/include-combining.md).

**Checked by** [`tests/edge/chapter-07.hurl`](../tests/edge/chapter-07.hurl).
