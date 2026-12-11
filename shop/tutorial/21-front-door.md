# 21. A front door

**What you will see:** the store on `https://localhost:8443`, with nginx terminating TLS in front of the edge and
sending `/static/` straight to the origin. First, though, a sign-in through it that drops you off the TLS site,
because of the one setting most first deployments get wrong: the ports the edge writes into redirects.

The Frontcache server image speaks plain HTTP on 9080 and terminates no TLS. Something in front of it does, here
nginx, and on a real site often a load balancer or a CDN.

```
browser ──https :8443──▶ nginx ──http──▶ edge :9080 ──▶ origin :8000
                           └──── /static/ ────────────▶ origin :8000
```

## Do this

```bash
docker compose --profile tls up -d --wait
```

nginx makes itself a self-signed certificate on first start, so `curl` needs `-k` and a browser warns once. Then:

```bash
curl -sk -o /dev/null -D- https://localhost:8443/p/18 | grep -iE '^server|x-frontcache-(id|trace-request.0)'
curl -sk -o /dev/null -D- https://localhost:8443/static/shop.css | grep -ic x-frontcache-id     # 0: never at the edge
```

The page went through nginx and then the edge, whose headers came back intact. The stylesheet never reached the edge:
no `x-frontcache-id`, only the origin's own `x-frontcache-component-maxage`.

**Break it first.** Sign in the way the browser does, as the edge sees it from nginx, with no word about TLS:

```bash
docker compose exec nginx curl -s -o /dev/null -w '%{redirect_url}\n' \
  -H 'Host: localhost' -d name=Alex -d return=/account http://edge-cdn:9080/login
```

```
http://localhost:8080/account
```

That is the `Location` the edge writes after a sign-in, and it is wrong on both counts. It sends a visitor who signed
in over https to plain http, and to port 8080, which this site has no business sending anyone to. The origin answered
`303 See Other` with `Location: /account`. The edge made it absolute, because a redirect leaving the edge should name
the site and not the origin. It took the host from the request, the scheme from the connection nginx made (http),
and the port from `front-cache.http-port`.

**Now through the door:**

```bash
curl -sk -o /dev/null -w '%{redirect_url}\n' -d name=Alex -d return=/account https://localhost:8443/login
```

```
https://localhost:8443/account
```

Open https://localhost:8443/login in a browser and sign in: you land on your account page, still on the door.

## Watch this number

The redirect's port. The edge listens on **9080**, compose publishes it on **8080**, and the door is **8443**. The
edge never writes 9080 anywhere: a redirect carries the port the *visitor* uses, which only configuration can tell it.

## Why

**`front-cache.http-port` and `front-cache.https-port`** are the client-facing ports, not the ports Frontcache listens
on. They exist for one job: rewriting redirects. Here they are 8080 and 8443
([`frontcache.properties`](../frontcache/conf/frontcache.properties)), because that is where compose and the door
publish. On a real site behind TLS they are 80 and 443, which means no port at all in the URL. Leave them at the
listening port, and every redirect sends people to `:9080`.

**The scheme** is the other half. The usual way to tell the edge is the header nginx adds for it:

```nginx
proxy_set_header X-Forwarded-Proto $scheme;
```

The edge believes it only from a proxy it trusts, the same rule as `X-Forwarded-For` ([chapter 13](13-one-loud-client.md)).
nginx sits on the `cdn` network, in the trusted range, so it is believed, and the edge writes
`https://localhost:8443/account` itself, with the port from `front-cache.https-port`. That is what
[`nginx/default.conf`](../nginx/default.conf) does.

**The header names the visitor's scheme, not the origin's.** Left to its default, `match`, the edge would also call the
origin on https for such a request - and this origin, like most behind a TLS-terminating door, speaks plain http, so
every request that reaches it would fail. One line in `frontcache.properties` keeps the origin calls on http, whatever
the visitor used:

```properties
front-cache.origin-scheme=http
```

(`https` is for an origin that serves nothing else; Frontcache 2.14.0 and older had no such setting, and a door had to
send no `X-Forwarded-Proto` and rewrite the redirect with `proxy_redirect` instead.)

On a site that is https end to end, `front-cache.public-scheme=https` in `frontcache.properties` states the scheme for
every URL the edge writes. It does not suit this laptop, where the same edge is also reached on plain `:8080`.

**The rest of the door's config:**

- `X-Forwarded-For $proxy_add_x_forwarded_for` appends the visitor's address, which the edge reads right to left, so a
  visitor who sends the header themselves cannot choose the address the guard counts.
- `/static/` goes to the origin directly. Caching it at the edge would only copy what the origin serves from memory,
  and a front door that is also a static file server is the common production shape.
- `gzip on` compresses for the visitor what the edge sends plain.
- `proxy_buffer_size 64k`: with `front-cache.log-to-headers=true`, as here, a cold category page carries a trace header
  for each of its 24 cards, more than nginx's default 4k of response headers. Past it, nginx answers `502 upstream sent
  too big header`. With the trace off, as on most real sites, the default is plenty.

[`front-door/`](https://github.com/eternita/edge-examples/tree/main/front-door), beside this directory in the repository, is the production-shaped recipe: `:80` redirecting
to `:443`, HTTP/2, the unbuffered `/fc-dashboard.stream` and a smoke test.

**Read more:** [console-dashboards.md, *the recurring trap*](https://github.com/eternita/frontcache/blob/main/docs/console-dashboards.md)
and [docker.md](https://github.com/eternita/frontcache/blob/main/docs/docker.md).

**Checked by** [`tests/edge/chapter-21.hurl`](../tests/edge/chapter-21.hurl), which needs the profile:
`docker compose --profile tls --profile tests run --rm tests --test edge/chapter-21.hurl`. It checks the page, the
gzip, the bypass and both redirects, and that the header alone moves the redirect to the door while the origin call
stays on http.
