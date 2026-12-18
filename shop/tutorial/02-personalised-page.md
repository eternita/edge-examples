# 2. A personalised page, mostly cached

**What you will see:** a signed-in shopper with something in the cart sees "Hi, Sam" and "Cart (1)" on a page whose
every other fragment is shared with every other visitor. The origin renders the two personal fragments on each view,
and nothing else.

## Do this

In a browser, at http://localhost:8080: tick **show render stamps** in the footer, **Sign in** with any name, add a
product to the cart and go back to the home page. Reload a few times. The stamps of the greeting and the cart badge
change on every reload. Those of the header, the promo and the product cards stay put.

Or with curl, with a cookie jar:

```bash
curl -s -o /dev/null http://localhost:8080/                       # a guest warms the page
curl -s -c /tmp/edge-supply.jar -o /dev/null -d 'name=Sam&return=/' http://localhost:8080/login
curl -s -b /tmp/edge-supply.jar -o /dev/null -d 'id=25&return=/' http://localhost:8080/cart/add
curl -s -X POST http://localhost:8000/origin/stats/reset

curl -s -b /tmp/edge-supply.jar http://localhost:8080/ | grep -oE 'Hi, Sam|Cart \([0-9]+\)'
```

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

One page view: `"GET /fragments/greeting": 1`, `"GET /fragments/cart-badge": 1`, `"queries": 0`, and no `GET /`, no
header, no product card. (A `GET /fragments/beacon` is there too: that is [chapter 8](08-async.md).)

## Why

The home page is a layout of thirteen fragments. Ten of them (the header, the promo and eight product cards) are the
same for everyone and carry a TTL, and so does the page around them. The greeting and the cart badge read the session,
so they say `maxage 0`. They are also listed in
[`dynamic-urls.conf`](../frontcache/conf/dynamic-urls.conf), so the edge forwards them without even parsing them. The
personalised part of the page is two small requests that run no query, and the expensive part is rendered once.

The guest warms the page in this chapter because a signed-in customer's request never writes the cache. That is
[chapter 4](04-visitor-types.md)'s `no-store`.

**Read more:** [cache-concept.md §6, Fragments and includes](https://github.com/eternita/frontcache/blob/main/docs/cache-concept.md#6-fragments-and-includes).

**Checked by** [`tests/edge/chapter-02.hurl`](../tests/edge/chapter-02.hurl).
