# 19. The console

**What you will see:** the edge from the outside, while the simulator runs: its circuits ticking on the realtime
page, what it holds in its cache, every guard rule with how often it fired, the visitor types. Then a rule changed
while traffic flows, applied on the next request, with no restart.

The console is a separate process, the `console` service, on http://localhost:7080. It is not part of the edge: it
reads the edge through the same management API the tutorial has been calling with `curl` (`/frontcache-io`, with the
api key). It has no login here, so it is bound to 127.0.0.1, and for the same reason it is **read-only**.

## Do this

Start some traffic in a second terminal, for two minutes:

```bash
DURATION=2m docker compose --profile traffic run --rm traffic all
```

Then go through the screens:

| screen | what it shows | the chapter it answers |
|---|---|---|
| **Realtime monitor** (http://localhost:7080/realtime) | left, *Edges status*: each edge, online or not, its cache size, heap and CPU. Right, the `Guard` card (what arrived, and how much of it the guard passed on) and then a circuit per kind of work, each with its rate, latency percentiles and breaker state: `Cache-Input` (every request the guard passed), `Cache-Hit`, `Cache-Miss` (a fetch from the origin), `Cache-Bypass` (what is never cached) | 1, 9, 10 |
| **Cache** → View cache | the cached keys, and any entry's headers, tags and expiry. Invalidate (by URL pattern or tag) is a tab beside it | 1, 5 |
| **Guard** | every rule in order, with its action, whether it is a dry run, and its **Hits** since the node started or the rules were last reloaded | 11-18 |
| **Visitor Types** | the types `bots.conf` declares (`customer`, `impostor`), what each is based on, and its Hits | 3, 4, 15 |
| **Configs** | each config file as it sits on the edge's disk: guard rules, bots, dynamic URLs, fallbacks, resilience | |

While the simulator runs, the Hits of `search-flood`, `login-flood` and `impostor-limit` climb, `honeypot` and
`admin-office` move every few seconds with the scanner, and `ip-flood` counts what it would refuse (it is a dry run).
`Cache-Hit` runs at many times the rate of `Cache-Miss`.

**Change a rule live.** Close the checkout, as you might during an incident at the payment provider: one rule more
at the end of the file, sent to the edge with `set-config`, the call the console's Save button makes.

```bash
{ cat frontcache/conf/guard-rules.conf
  echo 'checkout-closed | uri~^/checkout | reject:503 Checkout is closed for a minute'
} > /tmp/guard-rules.conf

curl -s -H 'Authorization: Bearer CHANGE_ME' http://localhost:8080/frontcache-io \
  -d action=set-config -d file=guard-rules --data-urlencode content@/tmp/guard-rules.conf
```

```json
{"responseStatus":"OK", ..., "file":"guard-rules.conf","written":true,"applied":true,
 "backupFile":"guard-rules.conf.backup-20261205_141502","validationErrors":[],"warnings":["saved without a concurrency check - ..."]}
```

```bash
curl -s -w ' %{http_code}\n' http://localhost:8080/checkout        # Checkout is closed for a minute 503
```

The rule is on the Guard screen now, with its Hits. Put the file back the same way, or with git: the edge wrote the
bind-mounted file, so `git diff frontcache/conf` shows the change, and the old file is beside it as
`guard-rules.conf.backup-<time>` (git ignores those).

```bash
git checkout frontcache/conf/guard-rules.conf
curl -s -H 'Authorization: Bearer CHANGE_ME' 'http://localhost:8080/frontcache-io?action=reload-guard-rules'
```

## Watch this number

The Hits of `checkout-closed`: one per refused request, from the first one after the save. There is no restart:
applying the file zeroes every rule's Hits, as a reload does, but the rate counters carry on, so the search flood is
not handed a fresh minute by a config change.

## Why

**`set-config`** writes one config file on the node and applies it in the same call. `file` is one of five names
(`guard-rules`, `bots`, `dynamic-urls`, `fallbacks`, `resilience`), never a path: a caller cannot make it write
anywhere else. The content is checked first; a file with a rule the node cannot parse is refused with
`validationErrors`, and the running rules stay. The old file is kept as a timestamped backup, ten of them per file.
The console also sends `baseHash`, the SHA-256 of the file it showed you, and the node refuses the save if the file
changed in between, so two people editing at once cannot overwrite each other unseen. Without it the node saves and
warns, as above.

The `reload-*` actions are the other half: they re-read a file someone has already put on the node's disk. That is
what a deployment does after copying config out, and what this tutorial has done since chapter 11.

**Why read-only here.** A console without a `user` and `password` in its `frontcache-console.conf` shows no Edit
button, whatever else it is told: anyone who can reach its port can read it, so it must not also be able to
reconfigure the fleet. With a user configured, each Configs screen gets an editor and a Save that writes to one edge
or to all of them, through the call above. Either way the console must never be reachable from the internet: it holds
the api key of every node it reads, and it can invalidate their caches.

**Read more:** [console-dashboards.md](https://github.com/eternita/frontcache/blob/main/docs/console-dashboards.md)
and [install-guide.md §E](https://github.com/eternita/frontcache/blob/main/docs/install-guide.md#e-console--realtime-stats-and-cache-management)
(the console's own config).

**Checked by** [`tests/edge/chapter-19.hurl`](../tests/edge/chapter-19.hurl). It reads the console's Edges status and
Guard screen, finds a page among the cached keys, and makes the change above and undoes it.
