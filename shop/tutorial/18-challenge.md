# 18. Hand off to a challenge

**What you will see:** a rule that would rather ask than refuse. Over its limit, an impostor
([chapter 15](15-impostors.md)) should be sent to a challenge that a person can pass and a script cannot. This node
can issue no challenge, so it refuses instead, says so, and never sends anyone to a challenge nobody can pass.

## Do this

```bash
docker compose exec edge grep 'challenges with' /opt/frontcache-server/FRONTCACHE_HOME/logs/error.log | tail -1
```

```
ERROR o.frontcache.guard.GuardRuleEngine - Guard rule 'impostor-limit' challenges with 'pow', which cannot be passed:
front-cache.visitor.cookie-secret is not set, so no pass can be signed - the rule acts as its else action, reject:429
```

The node wrote that when it loaded the rule, and again at each reload. Run the impostor, and it gets the `else`: `429`s,
with no redirect anywhere.

```bash
DURATION=30s docker compose --profile traffic run --rm traffic impostor
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8080/fc-x/        # 404: no plugin, no challenge page
```

## Watch this number

The **Hits** of `impostor-limit` on the console's Guard Rules screen, http://localhost:7080/guard-rules, beside its
action, `challenge pow else reject:429`.

## Why

```
impostor-limit | client-type:impostor ; rate:20/1m | challenge pow else reject:429 Too Many Requests
```

An impostor is a script wearing a browser's User-Agent, or a real browser behind a proxy that strips the headers it
sends. A `429` refuses both. A challenge tells them apart: a person passes it, and a script does not bother.

**`challenge <provider>`** is a redirect that knows what it is for. When a plugin on the node offers the provider
**and** the node has a cookie secret, a matching `GET` gets a `302` to the plugin's page under `/fc-x/`, with
`Cache-Control: no-store`. The plugin checks the answer and has the node sign a pass, a cookie only this node's
secret can produce (`cookie-hmac:`). The next request carries the pass, and the rule lets it through. In addition:

- a visitor who already holds a pass is never challenged;
- a non-`GET` is never redirected, because the redirect would lose its body. It gets a `429` with `Retry-After`;
- an `<fc:include>`, and anything under `/fc-x/`, is never challenged.

**Without a provider** (no plugin offers it, it failed to start, or there is no `front-cache.visitor.cookie-secret`)
the rule acts as a **dry run**, unless it has an `else`. This one does, so the `else` answers. Either way the node
never sends anyone to a page that cannot let them through. That is the Community behaviour, and it is what this stack
runs: no challenge provider ships with it. `/fc-x/` is reserved for plugins all the same. The edge answers it itself,
the origin never sees it, and a path no plugin owns is a one-line `404`.

**Read more:** [guard-getting-started.md §4.1-§4.2](https://github.com/eternita/frontcache/blob/main/docs/guard-getting-started.md#42-sending-a-visitor-to-a-challenge-challenge)
(the pass, and the challenge).

**Checked by** [`tests/edge/chapter-18.hurl`](../tests/edge/chapter-18.hurl).
