# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Runnable examples for Frontcache, a reverse-proxy / servlet-filter page-fragment cache. They moved here from the
Frontcache repository's `examples/` (`eternita/frontcache`, checked out beside this one as `../frontcache`), which
keeps the product source, the docs and the log-analytics stack. Apache-2.0.

Each top-level directory is a **standalone project**: `shop/` (Docker Compose: the Edge Supply demo store),
`frontcache-jsp/` (Gradle, its own wrapper), `frontcache-spring/` (Maven), `frontcache-php/` (nothing to build),
`front-door/` (nginx, Docker / VM scripts), plus
`images/` (screenshots `frontcache-jsp/README.md` shows by relative path). There is no build at the root.

## Examples consume the published artifacts, never the source

They resolve `org.frontcache:*` from `https://repo.eternita.co/maven2` and run the published
`pavlikovskiy/frontcache-server` image, exactly as an application would - so each stays copyable on its own.
`frontcache-jsp` once declared `includeBuild('../..')` to compile against the source; its `settings.gradle` says why
that was removed. **Never reintroduce a composite build, or a relative path out of a project directory.** To try an
example against an unreleased core, `./gradlew publishToMavenLocal` in `../frontcache` and point the example at
`mavenLocal()` locally - and do not commit that.

Links into the Frontcache docs are absolute `https://github.com/eternita/frontcache/blob/main/docs/...` URLs; a
relative path out of this repository resolves to nothing on GitHub. The `docs/...` mentions in the
`FRONTCACHE_HOME/conf/*` comments are copies of the files Frontcache ships and name its docs the way those do.

## Running them

The two filter-mode examples need **JDK 25** - Frontcache is Java 25 bytecode and Jakarta EE 10 (`jakarta.servlet`),
so it will not load on an older JVM or in a `javax.servlet` container.

```bash
cd frontcache-jsp && ./gradlew appRun          # embedded Jetty 12 :8080 -> /example/index.jsp
```
```bash
cd frontcache-spring && mvn spring-boot:run    # Spring Boot 3.x :8080 -> /example
```

`frontcache-php` has nothing to build: copy the directory into a `DocumentRoot` and run a downloaded
`frontcache-server` in front of it (use case #2 - see its README).

### The shop

`shop/` is **Edge Supply**: one store defined in `shop/SPEC.md`, an origin per language under `shop/origins/<lang>/`
(only `node` so far, the reference), the published edge and console images, a Hurl suite, and the tutorial in
`shop/tutorial/` (chapters 0-10 so far, one `tests/edge/chapter-NN.hurl` each).

```bash
cd shop && docker compose up -d --wait                  # store :8080 (edge), :8000 (origin), console 127.0.0.1:7080
docker compose --profile tests run --rm tests           # tests/origin (the contract) + tests/edge (one per chapter)
docker compose --profile load run --rm load             # oha against the edge; LOAD_URL=http://origin:8000/p/5 for the origin
```

- **Shared, never per language:** `templates/` (Mustache), `data/products.json`, `static/`, `frontcache/conf/`,
  `frontcache/fallbacks/`, `tests/`, `tutorial/`. An origin owns only routing, headers, sessions, the combine handler and `/origin/*`. A behaviour change
  goes into `SPEC.md` and `tests/origin/` first, then into every origin.
- **`tests/origin/` is the definition of done** for an origin. Where `SPEC.md` and the suite disagree, fix the spec.
- **`frontcache/conf/` is the release's shipped config** with the shop's changes marked `Edge Supply`. When the
  pinned release moves, re-copy the new defaults (`docker cp` from `/opt/frontcache-defaults/conf` in the server
  image) and re-apply the marked changes, so the files stay a fresh install's plus the shop's.
- **`/origin/stats` is the tutorial's number.** Keep its keys stable (`"<METHOD> <route>"`): chapter tests and the
  tutorial quote them.
- **A chapter and its test change together.** `tutorial/NN-*.md` says what `tests/edge/chapter-NN.hurl` asserts; a
  number that moves in one moves in the other. A chapter that turns chaos on or opens a breaker resets them first
  (`tests/clean-start.hurl` does it for the whole suite), so one failed run does not fail the next.
- CI: `.github/workflows/shop.yml` runs the stack and the suite per origin language.

The front-door example has an executable check of its own (it needs Docker, so nothing runs it in CI):

```bash
cd front-door && ./smoke-test.sh
```

It brings the two-container compose stack up on 8080/8443 against a stand-in origin and asserts the five things the
nginx template exists to get right (cache hit on the second request, unbuffered `/hystrix.stream`, gzip on proxied
responses, `x-frontcache-*` headers surviving the hop, `ORIGIN_PATHS` bypass). `KEEP=1` leaves the stack up;
`FC_IMAGE=…` pins a different image. Run it after touching `render-nginx-site.sh`, `docker/`, or `vm/`.

Render the nginx config without installing anything:

```bash
FRONTCACHE_HOST=fc-server ORIGIN_HOST=origin.example.com front-door/render-nginx-site.sh | less
```

Jetty in the JSP example is pinned to **12.0.38** deliberately: 12.0.30+ bundles ASM ≥ 9.9, which is required to
scan Java 25 (class file v69) bytecode. An older Jetty crashes the embedded launcher during annotation scanning.

## Conventions that are easy to break

**The Frontcache version is hard-coded here, and moves at a Frontcache release.** Every README,
`frontcache-jsp/build.gradle` (`frontcacheVersion`), `frontcache-spring/pom.xml` (`frontcache.version`), and in
`front-door/` the `docker/.env.example`, `docker/docker-compose.yml` and `smoke-test.sh` image defaults, and in `shop/`
the `.env.example` and `compose.yaml` `FC_VERSION` defaults. Grep for the
old version and change every hit, together with the Frontcache repository's own docs. The examples deliberately
**pin an exact version**, so keep `latest` out of them.

**Topologies and ports are Frontcache's numbering**: **#1** filter inside a Java app, **#2** standalone proxy in
front of an app in any language, **#3** GSLB → N standalone edges → Java origin that also runs the filter. Standalone
server 9080, console 7080, the filter examples 8080/8443, the shop's edge 8080 (→ 9080) and origin 8000. `front-cache.http-port` / `https-port` are the
**client-facing** ports (80/443 behind a TLS terminator), not the port Frontcache listens on, because they drive
redirect rewriting. The server image publishes **9080** and terminates no TLS - that is why `front-door/` exists.

**The `x-frontcache-component-*` header contract** is owned by Frontcache's `docs/concept.md`;
`frontcache-php/README.md` and `shop/SPEC.md` echo it, and `shop/SPEC.md` §7 follows its `include-combining.md`. When
it changes there, it changes here.

**Nothing here needs credentials.** API keys and TLS material are placeholders (`CHANGE_ME`, `YOUR_API_KEY`,
self-signed certs from `front-door/tls/make-self-signed.sh`).

**Build output stays out of git** - see `.gitignore` (`build/`, `target/`, `.gradle/`, each example's
`FRONTCACHE_HOME/{cache,logs}/`, `front-door/docker/.env`, `shop/.env` and the shop origins' `node_modules/`).
