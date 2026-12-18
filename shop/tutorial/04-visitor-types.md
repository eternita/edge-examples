# 4. Visitor types

**What you will see:** the sign-up offer is on every page for a visitor, and gone once you sign in. Both pages come
from the same cache entry.

## Do this

In a browser: look at the home page (the orange "Sign up for 10% off" box), sign in with any name, and look again.

With curl:

```bash
curl -s http://localhost:8080/ | grep -c 'class="promo"'                                 # 1
curl -s -c /tmp/edge-supply.jar -o /dev/null -d 'name=Kim&return=/' http://localhost:8080/login
curl -s -b /tmp/edge-supply.jar http://localhost:8080/ | grep -c 'class="promo"'          # 0
curl -s -b /tmp/edge-supply.jar -D- -o /dev/null http://localhost:8080/ | grep 'trace-request.0:'
```

The last line ends in `"customer"`: the edge classified the visitor as a customer and still served the page
`from-cache`.

## Watch this number

There is no counter for this one: the promo's include is resolved or left out at the edge, and the page entry is the
same. The count of `class="promo"` in the page is the number.

## Why

[`bots.conf`](../frontcache/conf/bots.conf) declares a visitor type and the rule that assigns it:

```
@type customer like guest no-store
customer | cookie:shop_session ; request-type:toplevel | customer
```

A request carrying the `shop_session` cookie is a **customer**, which is a guest everywhere nothing names it. The
pages name it once: `<fc:include url="/fragments/promo" client="!customer"/>`, which means everyone except customers.

The edge only checks that the cookie is **present**. It never reads the value, and the origin decides whether a
session is real. `no-store` means a customer's request never writes the cache: the session cookie defines the type,
so a page that forgot to stay uncached for customers would cost a missed hit, never a leak of one customer's page to
the next visitor.

**Read more:** [cache-concept.md §6](https://github.com/eternita/frontcache/blob/main/docs/cache-concept.md#6-fragments-and-includes)
(`client=`) and the `VISITOR TYPES` section of [`bots.conf`](../frontcache/conf/bots.conf).

**Checked by** [`tests/edge/chapter-04.hurl`](../tests/edge/chapter-04.hurl).
