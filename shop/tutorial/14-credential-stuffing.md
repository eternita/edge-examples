# 14. Credential stuffing

**What you will see:** a client posts one sign-in after another from one address. After ten in a minute the edge
answers the rest itself, with a `429`. The sign-in form, and everyone else signing in, are untouched.

## Do this

```bash
docker compose --profile traffic run --rm traffic stuffer shoppers
```

The stuffer tries two sign-ins a second, with a new name each time:

```
actor         address                requests    2xx    3xx    403    404    429    4xx    5xx failed  chapter
stuffer       203.0.113.14                120      0     20      0      0    100      0      0      0  14
shoppers      198.51.100.1-10             331    302     29      0      0      0      0      0      0  12, 13
```

Twenty `3xx` (signed in: the demo takes any name), ten in each of the two one-minute windows the run touched, and
100 `429`s. The shoppers' sign-ins all went through.

From your own shell, the same in twelve requests:

```bash
for i in $(seq 12); do curl -s -o /dev/null -w '%{http_code} ' -d "name=user$i" http://localhost:8080/login; done; echo
# 303 303 303 303 303 303 303 303 303 303 429 429
```

That counter is your own address now, so your browser cannot sign in either until the minute is up. One address is
one counter: an office behind one NAT shares it, which is why the limit is generous and per minute.

## Watch this number

```bash
curl -s http://localhost:8000/origin/stats
```

`"POST /login"` grows by at most ten a minute for the stuffer, however fast it posts. The `429`s never reach the
origin, and they carry `Retry-After`, the seconds until the window rolls over.

## Why

```
login-flood    | uri~^/login$ ; method:POST ; rate:10/1m | reject:429 Slow down
```

`rate:10/1m` is true once one address has sent ten requests that match the rest of the condition inside the current
minute. Only `POST`s to `/login` feed the counter, so loading the form costs nothing. The edge moves `rate:` to the
end of the condition, whatever order you write it in, so the counter only ever sees what the rest selected.

On a real site the form has a password, and those ten are ten guesses a minute instead of thousands. The demo's
sign-in takes any name, so here every guess "works". The limit is what to watch.

What it does not do: a per-address limit stops one loud client. It does not stop a botnet that spreads its guesses
over thousands of addresses. That takes a challenge ([chapter 18](18-challenge.md)) or the origin's own lockout.

**Read more:** [rate-limit-howto.md §4.3](https://github.com/eternita/frontcache/blob/main/docs/rate-limit-howto.md)
and [guard-getting-started.md §5.5](https://github.com/eternita/frontcache/blob/main/docs/guard-getting-started.md#55-what-this-is-not).

**Checked by** [`tests/edge/chapter-14.hurl`](../tests/edge/chapter-14.hurl).
