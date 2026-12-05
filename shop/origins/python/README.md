# Edge Supply - the Python origin

The store of [SPEC.md](../../SPEC.md) in Flask 3, served by gunicorn. What the edge, the tests and the tutorial
see is the [Node origin](../node/)'s, byte for byte apart from the render stamps (`... by python`): the rendered
pages and fragments, the cache headers, the status codes, the combine envelope and `/origin/stats`. The rest is
ordinary Flask, such as the body of a redirect.

| file | |
|---|---|
| `server.py` | the app: routes, headers, sessions and cart, counters, chaos, and the combine handler (`combined_product_cards`, SPEC §7) |
| `gunicorn.conf.py` | one worker process with 64 threads |
| `requirements.txt` | the lockfile: every package at an exact version |

The stack is the one most Python shops would pick for a small server-rendered app. Mustache is
[chevron](https://pypi.org/project/chevron/), given the escaping of mustache.js (the reference's library), which
also escapes `'`, `/`, `` ` `` and `=`. gunicorn runs **one** worker process, because the sessions, carts, prices,
counters and the chaos switch are in memory: a second worker would be a second store. Its threads are the
concurrency, so a request asleep in a simulated query or in chaos `slow` blocks no other.

## Run it

With Docker, from `shop/`:

```bash
SHOP_LANG=python docker compose up -d --wait
```

Natively, with Python 3.12 or later, from this directory:

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
EDGE_URLS=http://localhost:9080 .venv/bin/gunicorn -c gunicorn.conf.py server:app    # :8000
```

`SHOP_ROOT` defaults to `shop/`, two levels up, where `templates/`, `data/` and `static/` are. The other settings
are SPEC.md §2's. Run it under gunicorn rather than `flask run`: chaos `down` closes the client's socket through
gunicorn.
