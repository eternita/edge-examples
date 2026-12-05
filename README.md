# edge-examples

Runnable examples for [Frontcache](https://github.com/eternita/frontcache): an app with Frontcache in front of it or
inside it, each one a standalone project that consumes the **published** artifacts (`org.frontcache:*` from
`https://repo.eternita.co/maven2`, and the `pavlikovskiy/frontcache-server` container image) - never a Frontcache
source checkout. Copy a directory anywhere and it still runs.

| directory | what | topology |
|---|---|---|
| [shop/](shop/) | **Edge Supply**, a demo store behind Frontcache, and a tutorial for its caching and guard: one `docker compose up`, the same origin in Node, Python, Go, Rust, PHP or Java, a Hurl suite that checks every chapter. The Java origin also runs Frontcache **inside** itself, as a servlet filter | #2 standalone, #1 filter |
| [front-door/](front-door/) | nginx on 80/443 in front of Frontcache - TLS, gzip, asset bypass, an unbuffered dashboard stream - as two containers or on a VM, with a Docker smoke test | #2 / #3 |

`frontcache-jsp/`, `frontcache-spring/` and `frontcache-php/` are retired: the shop's Java origin (both modes) and PHP
origin replace them, and each directory holds only a README that says where its parts went, until the next release.

The topology numbers are the ones Frontcache's
[deployment use cases](https://github.com/eternita/frontcache/blob/main/docs/deployment-usecases.md) use:
**#1** filter inside a Java app, **#2** standalone proxy in front of an app in any language, **#3** GSLB → N
standalone edges → a Java origin that also runs the filter.

## Requirements

The shop needs only Docker; the front door needs Docker, or an Ubuntu host for its VM variant.

```bash
git clone https://github.com/eternita/edge-examples.git
cd edge-examples/shop && docker compose up -d --wait     # http://localhost:8080
```

Running a shop origin without Docker needs that language's toolchain, and the Java one a **JDK 25**: Frontcache is
Java 25 bytecode and Jakarta EE 10 (`jakarta.servlet`), so it will not load on an older JVM or in a `javax.servlet`
container. Each directory's README has the rest.

## Elsewhere

- Installing Frontcache: [install guide](https://github.com/eternita/frontcache/blob/main/docs/install-guide.md)
- How it works, and the `x-frontcache-component-*` header contract: [concepts](https://github.com/eternita/frontcache/blob/main/docs/concept.md)
- Logs into Elasticsearch + Kibana: [log-analytics](https://github.com/eternita/frontcache/tree/main/log-analytics), in the Frontcache repository
- Plugins, and a template for one of your own: [eternita/edge-plugins](https://github.com/eternita/edge-plugins)

## License

Apache-2.0 - see [LICENSE](LICENSE) and [NOTICE](NOTICE).
