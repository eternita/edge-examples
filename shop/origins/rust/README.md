# The Rust origin

Edge Supply's origin in Rust: an implementation of [SPEC.md](../../SPEC.md) that answers like the
[Node reference](../node/server.js). The pages and fragments, the cache headers, the combine envelope and the
counters are the same byte for byte, apart from the render stamps (`... by rust`).

## Stack

- **axum 0.8** on **tokio** (multi-threaded) for the routing: the most common way to write an HTTP service in
  Rust today. The connections are served by **hyper** directly instead of `axum::serve`. Chaos `down` has to close
  the connection without answering (SPEC §6.2), and hyper does exactly that when the service returns an error for a
  request.
- **Mustache**: a small renderer in [src/mustache.rs](src/mustache.rs) instead of a crate. The pages must come out
  byte-identical to Node's `mustache`, which escapes `/`, `=` and `` ` `` as well as `& < > " '` (the sign-in form's
  hidden `return` field is `&#x2F;account`). The `mustache` crate escapes five characters and `ramhorns` four, and
  neither lets you replace the escaper. So the file holds the part of mustache.js the shared templates use:
  variables, sections, inverted sections, lists, lookups up the context stack, partials and the standalone-line rule.
- **hyper-util's client** for the invalidation calls (SPEC §8). The edges' management API is plain HTTP on the
  compose network, so the image needs no TLS stack.
- `serde_json` with `preserve_order`, so the JSON keys come out in the order Node writes them.
- The image is built with cargo-chef, so the compiled dependencies are a cached layer, and runs on
  `gcr.io/distroless/cc-debian12:nonroot`: about 37 MB, with no shell. The binary is its own health check
  (`edge-supply-origin healthcheck`).

Sessions, carts, prices, counters and the chaos switch live in memory, behind one mutex that is never held across an
`.await`, so no request waits for another one's sleep.

## Run it

From `shop/`:

```bash
SHOP_LANG=rust docker compose up -d --wait
```

The first `up` builds the image. With an empty build cache that takes well under a minute on a recent laptop. After
a change to `src/`, only this crate is recompiled.

Natively, with a current stable Rust toolchain:

```bash
cd origins/rust
EDGE_URLS=http://localhost:9080 cargo run --release      # :8000
```

`SHOP_ROOT` defaults to `shop/`, two levels above this directory, where `templates/`, `data/` and `static/` are.
Set it when the binary runs from somewhere else. `PORT`, `ORIGIN_DELAY_MS`, `FC_API_KEY` and `COMBINE` are as in
SPEC §2.

## Where things are

Everything is in [src/main.rs](src/main.rs), in SPEC order. `combined_product_cards` is the combine handler
(SPEC §7): one query for all the parts. `Counted`, the first argument of every route, counts the request and applies
chaos.

## Header names

hyper writes header names in lower case (`content-type`), which HTTP allows. Frontcache 2.14.0, however, finds a
cached page's `Content-Type` only under its usual spelling. Without it, a page served from the cache keeps its
`<fc:include>` markers unresolved. So the server writes title-case names (`title_case_headers(true)` in `main.rs`).
Any origin built on hyper, axum included, needs the same setting in front of this release. Frontcache 2.15.0 fixes
it, and the setting can go when the shop moves to that release.
