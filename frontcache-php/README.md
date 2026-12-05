# frontcache-php has moved

This example (a PHP app behind a standalone Frontcache, topology #2) is retired. Its successor is the
[Edge Supply](../shop/) store's **PHP origin**, [`shop/origins/php`](../shop/origins/php/): plain PHP 8.4 on Apache,
with the published `frontcache-server` image in front of it.

```bash
cd shop
SHOP_LANG=php docker compose up -d --wait     # http://localhost:8080
```

That needs only Docker: no PHP or Apache to install, and no Frontcache server to download and configure. It is a
whole store instead of one page, and every chapter of the tutorial runs against it.

| what this example showed | where it is now |
|---|---|
| the `x-frontcache-component-*` response headers | [`shop/origins/php/index.php`](../shop/origins/php/index.php); each route and its headers are [SPEC.md §4](../shop/SPEC.md#4-routes) |
| `<fc:include/>` markers in the page | the shared [templates](../shop/templates/) |
| a standalone Frontcache configured for the app | [`shop/frontcache/conf`](../shop/frontcache/conf/) and [`compose.yaml`](../shop/compose.yaml) |

The last release with this example is
[Frontcache 2.14.0](https://github.com/eternita/edge-examples/tree/acba9e6/frontcache-php). This README goes away
with the next release.
