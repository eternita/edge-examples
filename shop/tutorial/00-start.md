# 0. Start

**What you will see:** the store, through Frontcache, in one command. Three containers: the **origin** (the shop,
in Node for now), the **edge** (the published `frontcache-server` image, unmodified, with this directory's config
mounted into it) and the **console**.

```
browser ──▶ edge :8080 ──▶ origin :8000
               ▲
console :7080 ─┘
```

## Do this

You need Docker with Compose v2. Docker Desktop, OrbStack, Colima, Rancher Desktop and Podman Compose all work.

```bash
cd shop
docker compose up -d --wait
```

The first run builds the origin image, about a minute. Then open:

| | |
|---|---|
| http://localhost:8080 | the store, through the edge |
| http://localhost:8000 | the same store, straight from the origin |
| http://localhost:7080 | the console (bound to 127.0.0.1: it has no login) |

Now compare the two front pages. Through the edge you get the whole page. Straight from the origin you get a page
with gaps, and its source shows why:

```bash
curl -s http://localhost:8000/ | grep fc:include
```

```html
<fc:include url="/fragments/header"/>
<fc:include url="/fragments/greeting"/>
<fc:include url="/fragments/promo" client="!customer"/>
<fc:include url="/fragments/product-card?id=1" combine="true"/>
...
```

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

`lang` says which origin is running. `requests` counts what reached the origin, by route. Every chapter ends on a
number from here.

## Why

The origin writes pages as **layouts of fragments**: an `<fc:include>` marker per fragment. The edge fetches each
one (from its cache, or from the origin) and splices it in. Each fragment is a URL of its own, with its own lifetime
and tags, so the header can live for a day while the cart badge is never cached at all. The next chapters take the
markers one at a time.

The edge's config is [`frontcache/conf/`](../frontcache/conf/): the files a fresh Frontcache install ships, with
every change for this store marked `Edge Supply`. `git diff` there shows what you or the console changed.

**Rather click than type?** The chapters' scenarios are buttons too, in [the lab](../lab/README.md), a page on
http://localhost:8090 with the numbers graphed beside them. It is made for a screen-share; the chapters still say why.

```bash
docker compose --profile lab up -d --wait
```

**Read more:** [cache-concept.md](https://github.com/eternita/frontcache/blob/main/docs/cache-concept.md) - what Frontcache is, in
one page.

**Checked by** [`tests/edge/chapter-00.hurl`](../tests/edge/chapter-00.hurl).
