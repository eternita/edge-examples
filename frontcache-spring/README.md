# frontcache-spring has moved

This example (Frontcache as a servlet filter in a Spring Boot app, topology #1) is retired. Its successor is the
[Edge Supply](../shop/) store's **Java origin**, a Spring Boot 3 app on Java 25 that runs both ways: behind the
standalone edge, and with the filter inside it.

```bash
cd shop
docker compose -f compose.yaml -f compose.filter.yaml up -d --wait     # filter inside, http://localhost:8080
SHOP_LANG=java docker compose up -d --wait                             # behind the standalone edge
```

That needs only Docker. It is a whole store instead of one page, and the tutorial's caching and guard chapters run
against it unchanged in both modes. See [shop/origins/java/README.md](../shop/origins/java/README.md) for the wiring,
and for running it with a local JDK 25 and Maven.

| what this example showed | where it is now |
|---|---|
| `FilterRegistrationBean<FrontCacheFilter>` | [`FilterMode.java`](../shop/origins/java/src/main/java/com/example/shop/FilterMode.java), with the management API and the dashboard stream beside it |
| a `FRONTCACHE_HOME/conf` for filter mode | [`shop/frontcache/conf`](../shop/frontcache/conf/), which the filter mode mounts as its `FRONTCACHE_HOME/conf` |
| `org.frontcache:frontcache-core` from `repo.eternita.co` in a `pom.xml` | [`shop/origins/java/pom.xml`](../shop/origins/java/pom.xml) |
| the `<fc:component>` / `<fc:include>` tags in JSP views | [jsp-tags.md](https://github.com/eternita/frontcache/blob/main/docs/jsp-tags.md), with a worked page |

The last release with this example is
[Frontcache 2.14.0](https://github.com/eternita/edge-examples/tree/acba9e6/frontcache-spring). This README goes away
with the next release.
