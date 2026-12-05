# 17. Admin by address

**What you will see:** the price admin of [chapter 5](05-invalidation.md) answers the office and nobody else. The
origin does not check who is calling. The edge does, by client address, and a client cannot claim to be in the
office.

## Do this

From your laptop, which is the office here:

```bash
curl -s -d 'id=1&price=88.19' http://localhost:8080/admin/price        # 200 {"id":1,"price":"88.19",...}
```

From the internet, which is the simulator's scanner:

```bash
docker compose --profile traffic run --rm traffic scanner
```

The scanner's summary line has a `403` for each of its `POST /admin/price`.

Then break it, as in [chapter 13](13-one-loud-client.md):

```bash
VIA=direct DURATION=10s docker compose --profile traffic run --rm traffic scanner
```

The `403`s are gone, and in their place are `4xx`s: `400`s from the origin, which refused the scanner's post only
because it sent no price. The edge took the simulator's own address, a private one, for the scanner's, and a private
address is the office.

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

`"POST /admin/price"` counts your request and none of the scanner's, unless you ran it `VIA=direct`.

## Why

```
admin-office   | uri~^/admin/ ; !client-ip:@admins.txt | reject:403 Forbidden
```

[`admins.txt`](../frontcache/conf/admins.txt) is a list of addresses and CIDRs, one per line. On a real site it is the
office and the VPN. On this laptop it is the private ranges: your browser through the published port, a container on
the compose network. The simulator's visitors come from documentation ranges, which are never in it.

**`client-ip:` reads the address the edge resolved through `front-cache.client-ip.trusted-proxies`**, the same one a
rate rule counts, and never the best-effort column of the log. A client cannot write its way in. The test sends
`X-Forwarded-For: 10.0.0.5, 203.0.113.15` through the CDN: the client wrote the office address, and the CDN appended
the one it saw. The edge reads right to left, takes `203.0.113.15`, and answers `403`.

**And the way it goes wrong** is the `VIA=direct` run. An allow-list by address, behind a proxy the edge does not
trust, sees the proxy's address for every visitor. Behind a local nginx that is `127.0.0.1`, which is in nearly every
such list. Set `trusted-proxies` before you write a `client-ip:` rule.

The origin's admin should still authenticate its callers. This rule keeps the endpoint off the internet, and it does
not replace that.

**Read more:** [guard-getting-started.md §2](https://github.com/eternita/frontcache/blob/main/docs/guard-getting-started.md#2-the-format)
(`client-ip:`) and [§5.1](https://github.com/eternita/frontcache/blob/main/docs/guard-getting-started.md#51-the-one-thing-you-must-configure).

**Checked by** [`tests/edge/chapter-17.hurl`](../tests/edge/chapter-17.hurl).
