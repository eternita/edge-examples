# 23. Flash sale

**What you will see:** everything at once. A sale opens on Camping: the merchant marks all 24 products down from
the office, forty shoppers crowd the category, and every loud client of the guard chapters comes along: the crawler,
the scraper, the search flood, the credential stuffer, the scanner and the impostor. The edge serves the crowd from
its cache, with the new prices in it, while the rules of chapters 13-17 each go on doing their one job - and two of
them hold a client back instead of refusing it faster.

## Do this

```bash
curl -s -X POST http://localhost:8000/origin/stats/reset
docker compose --profile traffic run --rm traffic sale
curl -s http://localhost:8000/origin/stats
```

`sale` runs every actor for `DURATION` (a minute), plus a **merchant**, from an office address (`192.168.10.5`, in
[`conf/admins.txt`](../frontcache/conf/admins.txt)). The merchant posts a 20% markdown to `/admin/price` for each
product of the category when the sale opens, and puts the list prices back when it ends. The shoppers are 40 instead
of 10, and four times in five they go to the sale. `SALE=tools` puts another category on sale.

```
Edge Supply traffic, 1m through the CDN: the edge believed each actor's own address.

actor         address                requests    2xx    3xx    403    404    429    4xx    5xx failed  chapter
shoppers      198.51.100.1-40            1309   1189    120      0      0      0      0      0      0  12, 13
googlebot     192.0.2.10                   54     54      0      0      0      0      0      0      0  16
scraper       203.0.113.21                720    713      0      0      7      0      0      0      0  11, 16
search-flood  203.0.113.13                301     20      0      0      0    281      0      0      0  13
stuffer       203.0.113.14                 35      0     20      0      0     15      0      0      0  14, 23
scanner       203.0.113.15                180     30     30     30     90      0      0      0      0  11, 16, 17
impostor      203.0.113.16                121     40      0      0      0     81      0      0      0  15, 18
merchant      192.168.10.5                 48     48      0      0      0      0      0      0      0  5, 17, 23

The sale on camping: 903 of the shoppers' 974 pages came from the edge's cache (92.7%); the rest were rendered by the origin.
```

Read it row by row. **Shoppers**: not one refusal. Their 3xx are redirects they followed: the account page sending
them to sign in (chapter 12), the cart and sign-in forms sending them on. **Search flood**: 20 searches through in a minute that touched two windows, 281 refused (13).
**Stuffer**: 20 sign-ins, ten in each window, and 15 refusals, each held three seconds - 35 requests where a client
that did not wait would have sent 120 (14, and below). **Scanner**: its 403s are `/admin/price` from outside the office (17),
its 404s the probes and the honeypot (16), its 301s asking for the edge by address (11). **Impostor**: never more than
20 pages a minute served, 81 refused (15, 18). The **merchant**'s 48 are 24
markdowns and 24 restores, each through the edge from the office, which `/admin/` lets through.

## Watch this number

The **93%** above: of the pages a cache can serve to shoppers (the home page, categories, products), the share whose
page came from the edge. And at the origin, in `/origin/stats`:

```json
"GET /": 42, "GET /c/{category}": 4, "GET /p/{id}": 98, "GET /fragments/product-card": 82, "combine": {"batches": 59, "parts": 488}
```

Four category renders for the hundreds of category views: one per category, because a category page has no price of
its own to go stale. The markdown invalidated `product-25` … `product-48`, so each sale product's page, card and spec
table had to be rendered again after it, and the cards came back in 59 combined requests (chapter 7), not one request
each. Everything else the shoppers saw came from the cache.

## Why

Almost nothing in this chapter is new. That is the point: each rule decides one narrow thing, by what a request is or
by how often one address sends it, and none of them knows a sale is on. A shopper never meets one, because a shopper
never does what any of them is looking for:

```
account-gate   | uri~^/account ; !cookie:shop_session   | redirect:302 /login?return=${uri}
honeypot       | uri~^/no-crawl/                         | reject:404 Not Found | trap
admin-office   | uri~^/admin/ ; !client-ip:@admins.txt  | reject:403 Forbidden
search-flood   | uri~^/search$ ; rate:10/1m              | reject:429 Too many searches
login-flood    | uri~^/login$ ; method:POST ; rate:10/1m | delay:3s => reject:429 Slow down
impostor-limit | client-type:impostor ; rate:20/1m       | challenge pow else reject:429 Too Many Requests
crawl-pace     | client-type:bot ; uri~^/(c|p)/          | pace:2/1s burst=10 max-wait=10s else reject:429 Crawl slower
```

The cache does the rest. A price change is one call per product, and the tag reaches every fragment that prints the
price (chapter 5), so the sale price is everywhere at once, and nothing that does not show a price is touched.

**Where a sale still hurts.** Three things in the numbers above are the edge doing what it was told, at a cost:

- **A cold cache meets the crowd at once.** When the run starts on an empty cache, forty shoppers ask for the home page
  in the same second, and the origin renders it about forty times (`"GET /": 42` above): the edge does not hold back
  concurrent misses for the same page until the first one returns. An entry that exists but has expired is different, since `refresh: soft`
  (chapter 6) refreshes it once and serves the stale copy meanwhile. Invalidation removes the entry instead, so each
  marked-down product page is a cold miss for whoever asks first. Warm what the sale will hit before it opens, with a
  `curl` per page right after the markdown. In topology #3 the origin runs the filter as well, and its cache absorbs
  the misses of many edges.
- **A fresh install's lookup bulkhead is smaller than one page.** Every include is a `Cache-Hit` lookup, and the
  category page makes 24 of them at once. A fresh install allows 10 at a time, and a lookup over the limit is
  rejected and treated as a miss, so a cached card goes back to the origin. Whether that happens depends on timing,
  so it shows up as a count that is sometimes 2 instead of 1. The shop's
  [`resilience.properties`](../frontcache/conf/resilience.properties) allows 200, which covers a page's includes for
  many visitors at once. Size it from the most includes a page has, times the page views you serve concurrently.
- **Refusing does not slow a client down.** The flood got 281 `429`s in a minute, and asked again a moment after each
  one. A refusal costs the edge almost nothing, but the client is not slowed by it.

**Slow them down instead.** Two of the rules above answer that last point by holding a client rather than refusing it
faster. A held request holds no thread: the edge parks it, and caps how many it holds at once
(`front-cache.guard-rules.delay.max-held`, 2000, and 8 per address).

`delay:<d> => <answer>` holds the answer before sending it. `login-flood` sends the same `429` as before, three seconds
late, and a client that waits for each answer, as most scripts do, gets one attempt per hold. That is the stuffer's
row: 35 requests in the minute, not 120. A client that opens a connection per attempt is slowed only up to the
per-address cap, which is what the rate limit is still there for.

`pace:<n>/<window>` serves a client at an enforced rate: within it at once, over it held for its turn, and refused only
when its turn is further off than `max-wait`. That is what a crawler during a sale should get, rather than a limit it
hits and then retries against. `crawl-pace` gives every `bot` (impostors included: `@type impostor like bot`) two
catalogue pages a second, ten ahead of that at once. Googlebot crawls a page a second, so it is never held; a crawler
that asks faster waits its turn and is still served. A rule that holds is not terminal: `impostor-limit`, above it,
still answers the impostor first once it is over its 20 a minute.

**Read more:** [guard-getting-started.md](https://github.com/eternita/frontcache/blob/main/docs/guard-getting-started.md)
(every rule above, and §4.6-§4.7 for `delay:` and `pace:`), and
[rate-limit-howto.md §4.4](https://github.com/eternita/frontcache/blob/main/docs/rate-limit-howto.md) (the crawler
you want to slow down, not block).

**Checked by** [`tests/edge/chapter-23.hurl`](../tests/edge/chapter-23.hurl), and in CI by the simulator:
`DURATION=20s CHECK=1 ... traffic sale` asserts that the shoppers were always served and mostly from the cache, the
merchant's price changes all went through, every loud actor was refused as its chapter says, and every one of the
stuffer's refusals was held. The test plays one product of the sale so it can count: a shopper refused at `/admin/`,
the office's markdown, twenty views of the sale page with the new price, and at the origin no category render and one
card render. Then the stuffer's held refusal, and a crawler past its burst served half a second apart.
