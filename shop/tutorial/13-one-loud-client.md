# 13. One loud client

**What you will see:** one client searches five times a second. Search is never cached and costs the origin almost a
second each time, so that one client is a load no cache absorbs. The edge lets one address search ten times a minute
and refuses the rest with a `429`. First, though, you break it, the way most first deployments do: the edge counts
the wrong address, and every shopper is refused along with the flood.

## Do this

**Break it first.** Run shoppers and the flood with `VIA=direct`:

```bash
VIA=direct docker compose --profile traffic run --rm traffic shoppers search-flood
```

```
Edge Supply traffic, 1m over the compose network (VIA=direct): the edge believed no X-Forwarded-For,
so every actor below was one client to it - the simulator's own address.

actor         address                requests    2xx    3xx    403    404    429    4xx    5xx failed  chapter
shoppers      198.51.100.1-10             337    289     29      0      0     19      0      0      0  12, 13
search-flood  203.0.113.13                301     19      0      0      0    282      0      0      0  13
```

The shoppers got 19 `429`s, which is every search they tried once the flood had used up the minute. The edge counted
the simulator's own address for all of them, so the shoppers and the flood were one client and shared one budget:
20 searches across the two windows the run touched, 19 of them the flood's.

**Now through the CDN**, the default:

```bash
docker compose --profile traffic run --rm traffic shoppers search-flood
```

```
actor         address                requests    2xx    3xx    403    404    429    4xx    5xx failed  chapter
shoppers      198.51.100.1-10             326    299     27      0      0      0      0      0      0  12, 13
search-flood  203.0.113.13                301     20      0      0      0    281      0      0      0  13
```

The shoppers have no `429` at all, and of the flood's 301 searches, 20 got through. The run straddled two of the
rule's one-minute windows, ten in each.

What the edge counted is in its log, in the reason column:

```bash
docker compose exec edge grep search-flood /opt/frontcache-server/FRONTCACHE_HOME/logs/frontcache-failed-requests.log | tail -2
```

Through the CDN it reads `search-flood#203.0.113.13`, the flood's address. After the `VIA=direct` run it reads
`search-flood#172.…`, the simulator's own address on the compose network. That is the first thing to look at when a
rate rule refuses people it should not.

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

`"GET /search"`: ten from the flood in each minute window, however fast it asks, plus the shoppers' own. The
`429`s never reach the origin. A one-minute run of the flood alone is about 300 searches, of which 10 or 20 (one
window or two) reach the origin.

## Why

```
search-flood   | uri~^/search$ ; rate:10/1m | reject:429 Too many searches
```

**`rate:10/1m`** is true once one address has sent ten requests matching the rest of the condition inside the current
minute, and stays true until the minute rolls over. The window is a fixed slot, not a rolling one, so up to twice the
limit can pass across a boundary, as above. The `429` carries `Retry-After` (the seconds left in the slot) and
`Cache-Control: no-store`. The counter is per node and in memory. A reload keeps it, and a restart zeroes it.

**Whose address?** Frontcache never believes `X-Forwarded-For` from a client it has not been told to trust. If it did,
a client could send a new address with every request and get a fresh counter each time. So with
`front-cache.client-ip.trusted-proxies` empty, the limiter counts the **socket peer**. Behind nginx, a load balancer
or a CDN, that is the proxy, for every visitor on earth: the whole site is one client, and a rate rule refuses
everybody at once. `VIA=direct` did exactly that. The simulator arrived over the compose network, which no setting
trusts.

The fix is one line in [`frontcache.properties`](../frontcache/conf/frontcache.properties), naming whatever actually
terminates the client's connection:

```properties
front-cache.client-ip.trusted-proxies=10.250.80.128/25
```

Here that is the CDN's range: the `cdn` network of [`compose.yaml`](../compose.yaml), where the simulator sits and
writes each visitor's address in `X-Forwarded-For`. The edge walks that header **right to left** and takes the first
address that is not itself a trusted proxy. The leftmost entry is whatever the client wrote, and the rightmost
untrusted one is what the last trusted proxy saw. Properties are read at startup: to break it the real way, comment
the line out, `docker compose restart edge`, and run the simulator without `VIA`. You get the same table as above.

**What it is not:** a defence against many addresses. Ten thousand clients each under the limit all get through. It
stops one loud client, which is the traffic it exists for.

**Read more:** [rate-limit-howto.md](https://github.com/eternita/frontcache/blob/main/docs/rate-limit-howto.md)
(§3 step 1 is the trusted proxies) and [guard-getting-started.md §5](https://github.com/eternita/frontcache/blob/main/docs/guard-getting-started.md#5-rate-limiting-how-often-not-what).

**Checked by** [`tests/edge/chapter-13.hurl`](../tests/edge/chapter-13.hurl). It sends the flood and a shopper both
ways: as two clients through the CDN, and as one client over the compose network.
