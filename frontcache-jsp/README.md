# frontcache-jsp has moved

This example (Frontcache as a servlet filter in a plain JSP web app, topology #1) is retired. Its successor is the
[Edge Supply](../shop/) store's **Java origin**, which runs with the filter inside it:

```bash
cd shop
docker compose -f compose.yaml -f compose.filter.yaml up -d --wait     # http://localhost:8080
```

That needs only Docker. It is a whole store instead of one page, and the tutorial's caching and guard chapters run
against it unchanged. See [shop/origins/java/README.md](../shop/origins/java/README.md#with-the-filter-inside-topology-1)
for the filter wiring and how to run it without Docker.

| what this example showed | where it is now |
|---|---|
| `FrontCacheFilter` registered on the app | [`FilterMode.java`](../shop/origins/java/src/main/java/com/example/shop/FilterMode.java); the `web.xml` form is in [deployment-usecases.md §1.2](https://github.com/eternita/frontcache/blob/main/docs/deployment-usecases.md) |
| a `FRONTCACHE_HOME/conf` for filter mode | [`shop/frontcache/conf`](../shop/frontcache/conf/), which the filter mode mounts as its `FRONTCACHE_HOME/conf` |
| three fragments with different TTLs | [chapter 2](../shop/tutorial/02-personalised-page.md): a personalised page, mostly cached |
| the `<fc:component>` / `<fc:include>` tags | [jsp-tags.md](https://github.com/eternita/frontcache/blob/main/docs/jsp-tags.md), with a worked page |

The last release with this example is
[Frontcache 2.14.0](https://github.com/eternita/edge-examples/tree/acba9e6/frontcache-jsp). This README goes away
with the next release.
