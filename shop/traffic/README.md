# The traffic simulator

[k6](https://k6.io) in the stock `grafana/k6` image, playing the clients the guard chapters
([11-18](../tutorial/README.md#guard)) are about. It is the same for every origin language, because it only talks HTTP
to the edge.

```bash
docker compose --profile traffic run --rm traffic shoppers search-flood     # some actors
docker compose --profile traffic run --rm traffic all                       # all of them
DURATION=5m SHOPPERS=50 docker compose --profile traffic run --rm traffic shoppers
```

It runs for `DURATION` (default `1m`), then prints what each actor got back:

```
Edge Supply traffic, 1m through the CDN: the edge believed each actor's own address.

actor         address                requests    2xx    3xx    403    404    429    4xx    5xx failed  chapter
shoppers      198.51.100.1-10             326    299     27      0      0      0      0      0      0  12, 13
search-flood  203.0.113.13                301     20      0      0      0    281      0      0      0  13

  shoppers      browse, search now and then, add to the cart, sign in
  search-flood  five searches a second
```

The columns are the answers each actor got, by status. A redirect the actor followed counts once per hop. The rules'
windows are fixed minutes, so a one-minute run usually touches two, and gets a limit's worth in each.

## The actors

| actor | address | what it does | the rule it meets |
|---|---|---|---|
| `shoppers` | `198.51.100.1`-`.N`, one each | browse a category and a product, search now and then, add to the cart, open the account page, sign in. `SHOPPERS` of them (default 10), 1-3 s between pages | `account-gate` (12); none of the limits |
| `googlebot` | `192.0.2.10` | reads `robots.txt`, then crawls a page a second, keeping out of what it forbids | none: that is the point (16) |
| `scraper` | `203.0.113.21` | walks the catalogue as fast as it goes, following every link, the hidden one too | `ip-flood`, dry run (11); `honeypot` (16) |
| `search-flood` | `203.0.113.13` | five searches a second | `search-flood` (13) |
| `stuffer` | `203.0.113.14` | two sign-ins a second, a new name each | `login-flood` (14) |
| `scanner` | `203.0.113.15` | asks for the edge by address, probes `/wp-login.php` and `/.env`, posts to `/admin/price`, reads `robots.txt` and fetches what it forbids | `ip-access` (11), `honeypot` (16), `admin-office` (17) |
| `impostor` | `203.0.113.16` | two pages a second with Chrome's User-Agent and none of the `Sec-Fetch-*` headers Chrome sends | the `impostor` type and `impostor-limit` (15, 18) |

The addresses are from the documentation ranges of RFC 5737, so none of them belongs to anybody.

## How an actor gets an address of its own

The simulator stands for a **CDN in front of the store**. It reaches the edge from the `cdn` network of
[`compose.yaml`](../compose.yaml), whose containers get an address in `10.250.80.128/25`, and it writes each actor's
address in `X-Forwarded-For`, as a CDN does. The edge believes that header only from a proxy it trusts, and
[`frontcache.properties`](../frontcache/conf/frontcache.properties) names that range in
`front-cache.client-ip.trusted-proxies`. So a rate rule counts the scraper and a shopper separately, and the honeypot's
log line names the scraper's address, not the CDN's.

`VIA=direct` sends the same traffic over the compose network instead. No setting trusts that network, so the edge
ignores the header and counts the simulator's own address for every actor, which makes them all one client. That is
what an unset `trusted-proxies` does to a site behind any proxy, and [chapter 13](../tutorial/13-one-loud-client.md)
starts by doing it on purpose:

```bash
VIA=direct docker compose --profile traffic run --rm traffic shoppers search-flood
```

## Settings

| variable | default | |
|---|---|---|
| `DURATION` | `1m` | how long each actor runs (k6 durations: `30s`, `5m`) |
| `SHOPPERS` | `10` | how many shoppers, each its own address (at most 250) |
| `VIA` | `cdn` | `direct`: the edge believes no `X-Forwarded-For` (above) |
| `CHECK` | | set it, and each actor's answers are checked against its chapter: the shoppers and the crawler always served, the loud ones mostly refused, the scanner answered as each rule says. A miss exits non-zero. CI runs `DURATION=20s CHECK=1 ... all` after the suite |

The actors are in [`actors.js`](actors.js), one function each. [`run.sh`](run.sh) turns the arguments into `ACTORS`.

Two things the simulator does that a real client would not have to:

- **It follows redirects to the path only.** The edge writes its public port (`front-cache.http-port`, 8080) into a
  `Location`, and the simulator reaches it on 9080, as the CDN in front of it would.
- **The scanner asks for `10.250.80.2:9080`**, the edge's address on the `cdn` network, by sending it as the `Host`
  header. That is what reaches a site by address.
