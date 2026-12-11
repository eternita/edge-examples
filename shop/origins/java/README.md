# Edge Supply - the Java origin

Spring Boot 3 on Java 25: controllers, an interceptor, [JMustache](https://github.com/samskivert/jmustache) for the
shared templates. It implements [SPEC.md](../../SPEC.md) like every other origin, and it is the one origin that also
runs Frontcache **inside** itself, as a servlet filter. That is Frontcache's topology #1, with no edge container.

| file | what |
|---|---|
| [`ShopController.java`](src/main/java/com/example/shop/ShopController.java) | the routes (§4), sessions and cart (§5), the combine handler (§7), `/admin/price` (§8) |
| [`Instrumentation.java`](src/main/java/com/example/shop/Instrumentation.java) | `/origin/stats`, `/origin/chaos`, `/health`; the interceptor that counts and applies chaos |
| [`Catalogue.java`](src/main/java/com/example/shop/Catalogue.java), [`Templates.java`](src/main/java/com/example/shop/Templates.java), [`Stats.java`](src/main/java/com/example/shop/Stats.java) | `data/products.json` and the "database query", the Mustache setup, the counters |
| [`FilterMode.java`](src/main/java/com/example/shop/FilterMode.java) | the `filter` profile: `FrontCacheFilter`, the management API and the dashboard stream |

## Behind the standalone edge (topology #2)

From `shop/`:

```bash
SHOP_LANG=java docker compose up -d --wait
```

This is the same stack as every other language: the published `frontcache-server` image on `:8080` in front of this
app on `:8000`. The first build downloads Spring Boot and Frontcache and takes about two minutes. After that, the
Maven cache mount keeps a rebuild down to the compile.

**Include combining comes from the library.** `org.frontcache:frontcache-core` ships the origin's half of the
contract: `CombineRequest` reads the members and `CombineResponse` writes the envelope and its `x-frontcache-combine`
header. What is left in `ShopController.combinedProductCards` is the one thing only the app can do, a single batched
lookup. Every other language writes the protocol itself, in about thirty lines.

## With the filter inside (topology #1)

```bash
docker compose -f compose.yaml -f compose.filter.yaml up -d --wait
docker compose -f compose.yaml -f compose.filter.yaml --profile tests run --rm tests
```

`compose.filter.yaml` replaces the edge container with this app under the `filter` Spring profile. It takes the
edge's names and addresses, so the console, the tests and the traffic simulator reach it unchanged. Its
`FRONTCACHE_HOME/conf` is the same `frontcache/conf`, so the bots, guard rules, dynamic URLs and fallbacks are the
ones the standalone edge runs. The app listens twice:

- `:9080` (`:8080` on the host) is the store, through `FrontCacheFilter`. A cache miss goes down the filter chain to
  the controller, in the same request, instead of over the network.
- `:8000` is the same app without the filter. It is where the tutorial reads `/origin/stats`, and where the filter
  fetches includes from (`front-cache.origin-host=origin`, port 8000), as the standalone edge does.

All of the Frontcache-specific wiring is in `FilterMode.java`: one filter, the `/frontcache-io` servlet (the
management API that `/admin/price`, the console and the tests call), and the dashboard stream. The routes, headers
and templates do not change. That is the point of running it both ways: after the entry point, filter or proxy makes
no difference. One line of it is easy to miss: the filter is async-supported and mapped for the `ASYNC` dispatch as
well as `REQUEST`. A guard rule that holds a request and then serves it (chapter 23's `pace:`) parks it in Servlet
async and releases it by an async dispatch, which has to come back through the filter; mapped for `REQUEST` alone, the
node warns once and serves every such request at once.

The suite runs in both modes, chapter 9 (when the origin fails) included. On a cache miss the filter runs the app in
the same request, and an app answering 5xx there is an origin failure, as it is behind the standalone edge: the
filter serves the fallback and counts the call toward the breaker. That is so as of Frontcache 2.15.0; 2.14.0 handed
the app's own 5xx to the visitor unchanged.

## Without Docker

You need a JDK 25 and Maven 3.9.

```bash
cd origins/java
mvn package
SHOP_ROOT=../.. EDGE_URLS=http://localhost:9080 java -jar target/shop.jar     # :8000
```

For a standalone edge in front of it, see [the shop's README](../../README.md#without-docker). For the filter mode,
give it a `FRONTCACHE_HOME` with the shop's config, and point the config at this machine instead of the `origin`
container:

```bash
mkdir -p /tmp/fc-home && cp -r ../../frontcache/conf ../../frontcache/fallbacks /tmp/fc-home/
sed -i.bak 's/^front-cache.origin-host=origin/front-cache.origin-host=localhost/' /tmp/fc-home/conf/frontcache.properties
SHOP_ROOT=../.. FRONTCACHE_HOME=/tmp/fc-home EDGE_URLS=http://localhost:9080 \
  java -Dfrontcache.home=/tmp/fc-home -jar target/shop.jar --spring.profiles.active=filter   # :9080 and :8000
```
