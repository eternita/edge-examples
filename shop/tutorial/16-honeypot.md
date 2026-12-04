# 16. A honeypot

**What you will see:** a path no visitor is ever sent to. A person never sees the link, and a polite crawler is told
not to follow it, so whatever fetches it is a scraper or a scanner. The edge answers it itself, and its log line names
the address that fell in.

## Do this

The bait is already in place:

```bash
curl -s http://localhost:8080/robots.txt                  # Disallow: /no-crawl/
curl -s http://localhost:8080/ | grep no-crawl            # the footer's hidden link
```

Run the scraper (follows every link), the scanner (reads `robots.txt` for what it hides) and Googlebot (keeps out of
it) together:

```bash
docker compose --profile traffic run --rm traffic scraper scanner googlebot
docker compose exec edge grep honeypot /opt/frontcache-server/FRONTCACHE_HOME/logs/frontcache-failed-requests.log | tail -3
```

```
... GET error toplevel direct rejected 0 -1 "edge-cdn/no-crawl/" "203.0.113.21" edge-supply-1 guest "default" "python-requests/2.32.3" "honeypot#203.0.113.21" 404 "guest"
... GET error toplevel direct rejected 0 -1 "edge-cdn/no-crawl/" "203.0.113.15" edge-supply-1 guest "default" "zgrab/0.x" "honeypot#203.0.113.15" 404 "guest"
```

The reason column, `honeypot#203.0.113.21`, is the scraper. Googlebot never appears, and its summary line has no
`404`.

Now run the scraper again with `VIA=direct`, so the edge trusts no proxy (chapter 13):

```bash
VIA=direct DURATION=10s docker compose --profile traffic run --rm traffic scraper
```

The reason now names the simulator's own address on the compose network (`honeypot#172.…`), which is the proxy and
not the client. The column before it still says `203.0.113.21`. That column is best effort, the first forwarding
header whoever wrote it, and a scanner can write its own. Act on the reason, never on that column.

## Watch this number

The **Hits** of `honeypot` on the console's Guard Rules screen, http://localhost:7080/guard-rules. Then
`/origin/stats`: `"* (not found)"` does not move for any of them, because the origin was never asked.

## Why

Three pieces, all in this repository:

1. [`robots.txt`](../SPEC.md#4-routes), from the origin: `Disallow: /no-crawl/`. On a real site, **wait a day**
   before step 3, because crawlers keep a copy of `robots.txt`.
2. The bait, in [`page-end.mustache`](../templates/partials/page-end.mustache): a link moved off the screen, out of
   the tab order, hidden from screen readers, `rel="nofollow"`.
3. The rule, in [`guard-rules.conf`](../frontcache/conf/guard-rules.conf):

   ```
   honeypot       | uri~^/no-crawl/ | reject:404 Not Found | trap
   ```

`trap` makes it a honeypot rule:

- **Its log line names the address the edge resolved**, through `front-cache.client-ip.trusted-proxies`. That is
  the address a `client-ip:` rule matches, so it is the one you can act on.
- **Only a visitor's own request is a hit.** An `<fc:include>` of the path is the origin's page asking, never a
  visitor, so a template that included it by mistake would not catch everyone who opened that page.

What happens to the address is up to you: the rule refuses the trap and nothing else. A shared address (an office, a
mobile carrier) holds many people. A plugin observing `guard.matched` events can put the address on a list for a
while, and a rule naming that list decides what it gets.

Never point a trap at a path a real page links to visibly, or at one your own tools fetch (a link checker, a warmer).

**Read more:** [guard-getting-started.md §4.4](https://github.com/eternita/frontcache/blob/main/docs/guard-getting-started.md#44-a-honeypot-trap).

**Checked by** [`tests/edge/chapter-16.hurl`](../tests/edge/chapter-16.hurl).
