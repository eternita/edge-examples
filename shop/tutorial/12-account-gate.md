# 12. Logged-out visitors never reach /account

**What you will see:** a visitor without a session who asks for their account is sent to the sign-in page by the edge.
The origin renders `/account` only for someone who has a session.

## Do this

```bash
curl -s -X POST http://localhost:8000/origin/stats/reset
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' http://localhost:8080/account
# 302 http://localhost:8080/login?return=/account
```

In a browser: open http://localhost:8080/account signed out, and you get the sign-in form. Sign in with any name and
you are back on your account page.

The shoppers of the simulator open their account now and then, some of them before they have a session:

```bash
docker compose --profile traffic run --rm traffic shoppers
```

Their `3xx` column counts those redirects and the ones after a sign-in or an add to cart.

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

There is no `"GET /account"` for the anonymous requests. Only a visitor with a session reaches the origin.

Then send a session cookie the origin never issued:

```bash
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -b 'shop_session=made-up' http://localhost:8080/account
# 302 http://localhost:8080/login?return=%2Faccount
```

That one passed the edge, and `"GET /account": 1` says the origin answered it. The `Location` tells you who: the edge
writes `return=/account`, and the origin encodes it, `return=%2Faccount`.

## Why

```
account-gate   | uri~^/account ; !cookie:shop_session | redirect:302 /login?return=${uri}
```

Without a session the origin's answer to `/account` is always "sign in", so the edge can give that answer itself.
`${uri}` is the path that was asked for. The sign-in page sends you back there.

- **302, not 301.** The answer depends on a cookie that changes the moment someone signs in. A browser that cached a
  301 would keep sending them to the sign-in page.
- **Presence only.** The edge checks that the cookie is there and never reads its value. Whether the session is real
  stays the origin's decision, which is why the made-up cookie got through, and the origin refused it.
- **Crawlers are redirected too.** They carry no session, so they stop costing origin renders on a page they could
  never see. To let them through anyway, add `; client-type:guest` to the condition.
- **No loop.** The target, `/login`, does not match the rule's own condition. A rule whose target its condition
  matches is refused when the file loads, and the usual fix is an `allow` rule for the sign-in page above it.

**Read more:** [guard-getting-started.md §4](https://github.com/eternita/frontcache/blob/main/docs/guard-getting-started.md#4-recipe-send-logged-out-visitors-to-the-login-page).

**Checked by** [`tests/edge/chapter-12.hurl`](../tests/edge/chapter-12.hurl).
