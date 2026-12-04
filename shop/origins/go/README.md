# Edge Supply - the Go origin

The store of [SPEC.md](../../SPEC.md) in Go. It is the same store as the [Node origin](../node/), the reference:
same templates, catalogue, headers and counters. Only the render stamps say `by go`.

## Stack

- The standard library's `net/http`, routed by `http.ServeMux` with Go 1.22 patterns (`GET /p/{id}`). No framework:
  that is how most Go services this size are written.
- [`github.com/cbroglie/mustache`](https://github.com/cbroglie/mustache) for the shared templates. It is the most
  used Mustache library for Go, but two of its defaults differ from Node's `mustache`, so `main.go` changes them:
  - **Escaping.** It escapes like `html/template`, so `"` becomes `&#34;` and `/`, `` ` ``, `=` are left alone. Each
    template is given mustache.js's escape function instead, so the HTML is byte for byte Node's.
  - **Partials.** It parses a partial at render time with its default escaper, not the template's. The partials are
    therefore inlined into the pages when the templates load.
- A static binary (`CGO_ENABLED=0`) on `gcr.io/distroless/static-debian12:nonroot`: about 11 MB, no shell, running as
  a non-root user. The image has no `wget` for the `HEALTHCHECK`, so the binary checks itself: `origin healthcheck`
  GETs `/health` and exits 0 or 1.

Go 1.27, the version in `go.mod` and the build image.

## Run it

From `shop/`, in place of the Node origin:

```bash
SHOP_LANG=go docker compose up -d --wait
```

Or put `SHOP_LANG=go` in `.env`. The first `up` builds the image, which takes about ten seconds.

Natively, from this directory. `SHOP_ROOT` is where `templates/`, `data/` and `static/` are; it defaults to `../..`,
which is `shop/` from here:

```bash
EDGE_URLS=http://localhost:9080 SHOP_ROOT=../.. go run .     # :8000
```

The settings are the environment variables of [SPEC.md §2](../../SPEC.md#2-configuration).

## Where things are

Everything is in `main.go`, in the order of the spec:

- `routes()` holds every route of §4. Each one is registered through `route()`, which counts it (§6.1) and
  applies chaos (§6.2). `down` hijacks the connection and closes it without writing a response.
- `combinedProductCards` is the combine handler (§7): one query for all the parts, answered in request order.
- `adminPrice` and `invalidate` do the price change and the edge invalidation (§8).

## How it differs from Node

The edge and the tests see the same thing from both origins: the rendered HTML, the §4 headers, statuses,
`Location`s, the cookie, the `/origin/*` JSON, the combine envelope and the counters. Where the Node version's
behaviour comes from Express or JavaScript rather than from the spec, this one does what Go does:

- Paths match exactly. `/fragments/header/` and `/FRAGMENTS/HEADER` are not found, and `ServeMux` redirects a
  path such as `//` or `/a//b` to its clean form.
- An id is a plain integer (`id=7.0` is not found), and a repeated query parameter takes its first value.
- A redirect has Go's body: a small HTML link for a GET, and nothing for a POST.
- A malformed JSON body is treated like a missing field (a 400), not a 500.
- A static-file request with any method other than GET is the not-found page, and only counted there.
