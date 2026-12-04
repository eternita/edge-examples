# 11. Exemptions first, dry-run always

**What you will see:** a scanner asks for the store by its address instead of its name. The edge sends it to the name
before the cache or the origin hears of it. The node's own callers ask by address too, and keep working. A rule first
goes in as a dry run, which counts what it would do and does nothing.

This is the first guard chapter. The guard is a list of rules in
[`guard-rules.conf`](../frontcache/conf/guard-rules.conf) that the edge checks on every request **before** the cache
and the origin. A rule says when (a condition) and what (reject, redirect, or let through). A request a rule answers
costs nothing downstream. The file ships with this store's rules already in it, one chapter each, at the end.

The guard chapters use the **traffic simulator**: k6 playing named clients (shoppers, a crawler, a scraper, a
scanner...), each from an address of its own. [`traffic/README.md`](../traffic/README.md) has the list.

## Do this

Ask for the store by address, in a browser or with curl:

```bash
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' http://127.0.0.1:8080/p/1     # 301 http://localhost:8080/
```

Open http://127.0.0.1:8080 in a browser and you land on http://localhost:8080/.

**Now the way the rule should have gone in: as a dry run.** In
[`guard-rules.conf`](../frontcache/conf/guard-rules.conf) add `| dry-run` to the `ip-access` line, and reload the
rules. No restart is needed:

```
ip-access      | host:ip | redirect:301 http://localhost:8080/ | dry-run
```
```bash
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=reload-guard-rules'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/p/1                       # 200: watched, not acted on
```

Open the console's **Guard Rules** screen, http://localhost:7080/guard-rules. `ip-access` has a `dry-run` badge and
**Hits** that rise with every request by address. The request log names the rule on every request it matched:

```bash
docker compose exec edge grep -c 'ip-access:dry-run' /opt/frontcache-server/FRONTCACHE_HOME/logs/frontcache-requests.log
```

Once the Hits match what you expect, take `| dry-run` off (`git checkout frontcache/conf/guard-rules.conf`) and
reload again. Then let the scanner loose:

```bash
docker compose --profile traffic run --rm traffic scanner
```

Its line in the summary has a `3xx` for each round: the request by address, redirected.

## Watch this number

The **Hits** of `ip-access` on the Guard Rules screen, against the origin's counters. A request by address never
reaches `/origin/stats`.

Look at `ip-flood`, the last rule, while the scraper runs:

```bash
docker compose --profile traffic run --rm traffic scraper
```

Its Hits climb into the hundreds, and the scraper's summary line shows no `429`. That rule is a dry run, and stays one
here.

## Why

**The rule.** `ip-access | host:ip | redirect:301 http://localhost:8080/` matches a request whose `Host` is an IP
literal. A person types a name, so a request by address is something walking the internet's address space. Every such
request would otherwise be a cache miss and an origin render. The target is absolute, so its host has to be listed in
`front-cache.guard-rules.allowed-redirect-hosts` (here `localhost`). Nothing is allowed implicitly, which is the
guard's protection against open redirects.

**Exemptions first.** Rules run top to bottom, and the first match wins. An `allow` rule above another is an exemption
from it. The five above `ip-access` cover what calls a node by address: a load balancer's health check
(`/fc-ping.jsp`), the console and the agents (`/frontcache-io`), the dashboard stream under both its names, and
`/fc-metrics`. Without them, a rule like `ip-access` would redirect your own infrastructure, and the node would look
unhealthy. The node WARNs at startup when it sees that. This standalone server answers `/frontcache-io`, the stream
and `/fc-metrics` with servlets outside the guard, so here those four exemptions count no Hits. In an app running
the Frontcache filter they are behind it, and the same file has to work there.

**Dry-run always.** `| dry-run` evaluates the rule, counts it and logs it, and leaves the request alone. It is how
you learn what a rule would catch before it catches anyone: the console's Hits, and in
`frontcache-requests.log` a `<rule>:dry-run` on every request it matched. `ip-flood`, a blanket limit of 100 requests
per 10 seconds per address, ships as a dry run and stays one here, because the load test of
[chapter 10](10-what-it-buys.md) is one loud client on purpose. Its Hits are what it would have refused. A reload
re-reads the file in place, and it zeroes the Hits.

**Read more:** [guard-getting-started.md](https://github.com/eternita/frontcache/blob/main/docs/guard-getting-started.md),
§3 (this recipe) and §6 (rolling a rule out).

**Checked by** [`tests/edge/chapter-11.hurl`](../tests/edge/chapter-11.hurl).
