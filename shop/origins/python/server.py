"""Edge Supply - the Python origin, a port of the Node reference to Flask. See ../../SPEC.md.

Everything a reader would recognise from their own app lives here: routing, the session and cart,
and the response headers that tell Frontcache what to cache. The markup is in ../../templates and
the catalogue in ../../data, shared with every other origin language, so this file holds only what
is per language. Section numbers (§) are SPEC.md's.

Run it under gunicorn with ONE worker process (gunicorn.conf.py): the sessions, carts, prices,
counters and the chaos switch are in this process's memory.
"""
import json
import os
import re
import socket
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from secrets import token_hex
from urllib.parse import parse_qs, quote

import chevron
import chevron.renderer
from flask import Flask, Response, g, jsonify, redirect, request, send_from_directory

# ---- configuration (§2) ---------------------------------------------------------------------
ROOT = Path(os.environ.get('SHOP_ROOT') or Path(__file__).resolve().parent.parent.parent).resolve()
PORT = os.environ.get('PORT') or '8000'  # gunicorn.conf.py binds it
DELAY_MS = float(os.environ.get('ORIGIN_DELAY_MS') or 150)
SEARCH_DELAY_MS = 800
EDGE_URLS = [s.strip() for s in (os.environ.get('EDGE_URLS') or 'http://edge:9080').split(',') if s.strip()]
FC_API_KEY = os.environ.get('FC_API_KEY') or 'CHANGE_ME'
COMBINE = (os.environ.get('COMBINE') or 'on').lower() != 'off'
LANG = 'python'
SESSION_COOKIE = 'shop_session'

# ---- templates and data (§3) ----------------------------------------------------------------
def load_dir(name):
    return {f.stem: f.read_text('utf-8') for f in (ROOT / 'templates' / name).glob('*.mustache')}


pages, fragments, partials = load_dir('pages'), load_dir('fragments'), load_dir('partials')

catalogue = json.loads((ROOT / 'data' / 'products.json').read_text('utf-8'))
categories = catalogue['categories']
products = {p['id']: {**p, 'specs': dict(p['specs'])} for p in catalogue['products']}

# SPEC §3 asks for the library's default HTML escaping, and the reference's library, mustache.js,
# also escapes ' / ` and =. chevron escapes only & < > ", so give it mustache.js's table: the
# rendered HTML is then the same bytes in both origins (/search?q=it's, a name with a quote).
_ESCAPES = str.maketrans({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
                          '/': '&#x2F;', '`': '&#x60;', '=': '&#x3D;'})
chevron.renderer._html_escape = lambda s: s.translate(_ESCAPES)

# ---- instrumentation (§6) -------------------------------------------------------------------
# One lock for everything shared between request threads. It is held for a counter update, never
# across a sleep, so it serialises nothing.
lock = threading.Lock()
stats = {}
chaos = {'mode': 'ok', 'ms': 0, 'path': '/'}


def reset_stats():
    since = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    stats.clear()
    stats.update(lang=LANG, since=since, requests={}, queries=0, combine={'batches': 0, 'parts': 0}, beacons=0)


reset_stats()


def count(key):
    with lock:
        stats['requests'][key] = stats['requests'].get(key, 0) + 1


def to_id(value):
    """A product id from a query, a form or JSON; anything that is not an integer finds nothing."""
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


# One "database query": what makes an origin render cost something on a laptop. Every route that
# reads the catalogue calls it exactly once, whatever the number of products it reads (§6.1).
def query(ids):
    with lock:
        stats['queries'] += 1
    if DELAY_MS > 0:
        time.sleep(DELAY_MS / 1000)
    return [products[i] for i in ids if i in products]


# ---- helpers --------------------------------------------------------------------------------
def rendered():
    t = datetime.now(timezone.utc)
    return f'{t:%H:%M:%S}.{t.microsecond // 1000:03d} by {LANG}'


def cents(price):
    return round(float(price) * 100)


def money(c):
    return f'{c / 100:.2f}'


def initials(name):
    return ''.join(w[0] for w in name.split())[:2].upper()


def category_name(slug):
    return next((c['name'] for c in categories if c['slug'] == slug), None)


def in_category(slug):
    return [p for p in catalogue['products'] if p['category'] == slug]


# The cache contract (§4): what the edge may do with this response. Kept on the request and put
# on whatever response it ends with (after_request below).
def fc(maxage, tags=None, refresh=None):
    g.fc = {'x-frontcache-component-maxage': maxage}
    if tags:
        g.fc['x-frontcache-component-tags'] = tags
    if refresh:
        g.fc['x-frontcache-component-refresh'] = refresh


def render(template, view):
    return chevron.render(template, view, partials_dict=partials, partials_path=None)


def html(template, view, status=200):
    body = render(template, {'rendered': rendered(), 'combine': COMBINE, **view})
    return Response(body, status, content_type='text/html; charset=utf-8')


def text(body, status=200):
    return Response(body, status, content_type='text/plain; charset=utf-8')


def not_found():
    fc('0')
    return html(pages['not-found'], {'title': 'Not found', 'beaconPage': 'not-found'}, 404)


def product_view(p):
    return {'id': p['id'], 'name': p['name'], 'price': p['price'], 'color': p['color'],
            'initials': initials(p['name']), 'category': p['category']}


def safe_return(v, fallback='/'):
    """A relative path on this site, or the fallback - never a redirect to somewhere else (§5)."""
    return v if isinstance(v, str) and re.match(r'/(?![/\\])', v) else fallback


def body():
    """A JSON object or a form: POST /admin/price and /origin/chaos take either."""
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else request.form


# ---- sessions (§5): in memory, any name, no password ----------------------------------------
sessions = {}


def session():
    return sessions.get(request.cookies.get(SESSION_COOKIE, ''))


def new_session(name):
    sid = token_hex(16)
    sessions[sid] = {'name': name, 'cart': {}, 'orders': []}
    return sid


def set_session_cookie(resp, sid):
    resp.set_cookie(SESSION_COOKIE, sid, path='/', httponly=True, samesite='Lax')


# ---- the app --------------------------------------------------------------------------------
app = Flask(__name__, static_folder=None)  # /static/* is a counted route of its own, below
app.config['PROVIDE_AUTOMATIC_OPTIONS'] = False  # OPTIONS is no route here: 404, as in the reference
app.url_map.strict_slashes = False  # /search/ is /search, as in Express
app.json.sort_keys = False  # /origin/stats keeps its keys in the order they were counted


@app.after_request
def frontcache_headers(resp):
    for name, value in g.get('fc', {}).items():
        resp.headers[name] = value
    return resp


def drop_connection():
    # Chaos `down` (§6.2): close the connection without a byte of HTTP, as a crashed origin
    # would. Shutting the socket down sends the FIN now; gunicorn's own write of the response
    # then fails with EPIPE, which it ignores, and it closes the connection.
    request.environ['gunicorn.socket'].shutdown(socket.SHUT_RDWR)
    return Response(status=500)


def route(method, rule, name):
    """Count every request by its route (§6.1), and apply chaos (§6.2) to everything under
    chaos['path'] but the instrumentation itself and the health check."""
    key = f'{method} {name}'

    def register(handler):
        def view(**params):
            count(key)
            if request.path.startswith(chaos['path']):
                if chaos['mode'] == 'slow':
                    time.sleep(chaos['ms'] / 1000)
                if chaos['mode'] == 'error':
                    return text('chaos: error\n', 500)
                if chaos['mode'] == 'down':
                    return drop_connection()
            return handler(**params)
        app.add_url_rule(rule, key, view, methods=[method])
        return handler
    return register


# -- pages
@route('GET', '/', '/')
def home():
    featured = [p['id'] for c in categories for p in in_category(c['slug'])[:2]]
    query(featured)
    fc('10m', 'home')
    return html(pages['home'], {'title': 'Home', 'beaconPage': 'home', 'featured': [{'id': i} for i in featured],
                                'categories': categories})


@route('GET', '/c/<slug>', '/c/{category}')
def category(slug):
    name = category_name(slug)
    if not name:
        return not_found()
    ids = [p['id'] for p in in_category(slug)]
    query(ids)
    fc('bot:1d, guest:10m', f'category-{slug}')
    return html(pages['category'], {'title': name, 'name': name, 'count': len(ids),
                                    'products': [{'id': i} for i in ids], 'beaconPage': f'category-{slug}'})


@route('GET', '/p/<pid>', '/p/{id}')
def product(pid):
    found = query([to_id(pid)])
    if not found or str(found[0]['id']) != pid:  # /p/05 is not /p/5
        return not_found()
    p = found[0]
    fc('bot:30d, guest:1h', f"product-{p['id']}", 'soft')
    return html(pages['product'], {'title': p['name'], **product_view(p), 'categoryName': category_name(p['category']),
                                   'beaconPage': f"product-{p['id']}"})


@route('GET', '/search', '/search')
def search():
    q = request.args.get('q', '').strip()[:100]
    time.sleep(SEARCH_DELAY_MS / 1000)
    with lock:
        stats['queries'] += 1
    needle = q.lower()
    results = [p for p in catalogue['products'] if needle in p['name'].lower()][:24] if needle else []
    fc('0')
    return html(pages['search'], {'title': 'Search', 'q': q, 'hasQuery': q != '', 'count': len(results),
                                  'results': [{'id': p['id']} for p in results], 'beaconPage': 'search'})


# -- fragments
@route('GET', '/fragments/header', '/fragments/header')
def header():
    fc('1d', 'layout')
    return html(fragments['header'], {'categories': categories})


@route('GET', '/fragments/greeting', '/fragments/greeting')
def greeting():
    s = session()
    fc('0')
    return html(fragments['greeting'], {'signedIn': bool(s), 'name': s['name'] if s else ''})


@route('GET', '/fragments/cart-badge', '/fragments/cart-badge')
def cart_badge():
    s = session()
    fc('0')
    return html(fragments['cart-badge'], {'count': sum(s['cart'].values()) if s else 0})


@route('GET', '/fragments/product-card', '/fragments/product-card')
def product_card():
    if 'fc-combine' in request.args:
        return combined_product_cards()
    found = query([to_id(request.args.get('id'))])
    if not found:
        fc('0')
        return text('no such product\n', 404)
    p = found[0]
    fc('1h', f"product-{p['id']}")
    return html(fragments['product-card'], product_view(p))


# Include combining (§7; include-combining.md §4-§5): N cards, one origin request, ONE query.
def combined_product_cards():
    n = to_id(request.args.get('fc-parts'))
    if request.args.get('fc-combine') != '1' or n is None or not 1 <= n <= 100:
        return text('bad combined request\n', 400)
    qs = [request.args.get(f'fc-part-{i}') for i in range(n)]
    if None in qs:
        return text(f'missing fc-part-{qs.index(None)}\n', 400)
    ids = [to_id(parse_qs(q).get('id', [None])[0]) for q in qs]
    found = {p['id']: p for p in query(ids)}  # one query for every member, not one per card
    with lock:
        stats['combine']['batches'] += 1
        stats['combine']['parts'] += n
    stamp = rendered()
    parts = []
    for q, pid in zip(qs, ids):
        p = found.get(pid)
        if not p:
            parts.append({'q': q, 'status': 404, 'headers': {}, 'body': ''})
            continue
        parts.append({
            'q': q,
            'status': 200,
            'headers': {
                'Content-Type': ['text/html; charset=utf-8'],
                'x-frontcache-component-maxage': ['1h'],
                'x-frontcache-component-tags': [f"product-{p['id']}"],
            },
            'body': render(fragments['product-card'], {'rendered': stamp, **product_view(p)}),
        })
    resp = jsonify(v=1, parts=parts)
    resp.headers['x-frontcache-combine'] = '1'  # and no x-frontcache-component-* on the envelope
    return resp


@route('GET', '/fragments/stock', '/fragments/stock')
def stock():
    found = query([to_id(request.args.get('id'))])
    if not found:
        fc('0')
        return text('no such product\n', 404)
    p = found[0]
    n = p['stock']
    # soft: once the 10 s are up, the edge keeps serving the old line while ONE request refreshes it
    fc('10s', f"stock-{p['id']}", 'soft')
    return html(fragments['stock'], {'stock': n, 'out': n == 0, 'low': 0 < n <= 5, 'plenty': n > 5})


@route('GET', '/fragments/specs', '/fragments/specs')
def specs():
    found = query([to_id(request.args.get('id'))])
    if not found:
        fc('0')
        return text('no such product\n', 404)
    p = found[0]
    fc('30d', f"product-{p['id']}")
    return html(fragments['specs'], {'name': p['name'], 'price': p['price'], **p['specs']})


@route('GET', '/fragments/promo', '/fragments/promo')
def promo():
    fc('1d', 'promo')
    return html(fragments['promo'], {})


@route('GET', '/fragments/beacon', '/fragments/beacon')
def beacon():
    with lock:
        stats['beacons'] += 1
    fc('0')
    return text('')


# -- sign-in (§5)
@route('GET', '/login', '/login')
def login_form():
    fc('0')
    return html(pages['login'], {'title': 'Sign in', 'returnTo': safe_return(request.args.get('return'), '/account'),
                                 'beaconPage': 'login'})


@route('POST', '/login', '/login')
def login():
    name = request.form.get('name', '').strip()[:40]
    return_to = safe_return(request.form.get('return'), '/account')
    fc('0')
    if not name:
        return html(pages['login'], {'title': 'Sign in', 'returnTo': return_to, 'beaconPage': 'login',
                                     'error': 'Any name will do, but it cannot be empty.'}, 400)
    resp = redirect(return_to, 303)
    set_session_cookie(resp, new_session(name))
    return resp


@route('POST', '/logout', '/logout')
def logout():
    sessions.pop(request.cookies.get(SESSION_COOKIE, ''), None)
    fc('0')
    resp = redirect('/', 303)
    resp.delete_cookie(SESSION_COOKIE, path='/')
    return resp


@route('GET', '/account', '/account')
def account():
    s = session()
    fc('0')
    if not s:
        return redirect('/login?return=%2Faccount', 302)
    return html(pages['account'], {'title': 'Account', 'name': s['name'], 'hasOrders': bool(s['orders']),
                                   'orders': s['orders'], 'beaconPage': 'account'})


# -- cart (§5)
@route('GET', '/cart', '/cart')
def cart():
    s = session()
    lines = list(s['cart'].items()) if s else []
    found = {p['id']: p for p in query([i for i, _ in lines])} if lines else {}
    items = [{'id': i, 'name': found[i]['name'], 'qty': qty, 'price': found[i]['price'],
              'lineTotal': money(cents(found[i]['price']) * qty)} for i, qty in lines if i in found]
    total = money(sum(cents(i['price']) * i['qty'] for i in items))
    fc('0')
    return html(pages['cart'], {'title': 'Cart', 'empty': not items, 'items': items, 'total': total,
                                'beaconPage': 'cart'})


@route('POST', '/cart/add', '/cart/add')
def cart_add():
    p = products.get(to_id(request.form.get('id')))
    fc('0')
    if not p:
        return text('no such product\n', 400)
    s, sid = session(), None
    if not s:
        # A visitor who adds to the cart gets a session: the demo's "guest checkout".
        sid = new_session('guest')
        s = sessions[sid]
    with lock:
        s['cart'][p['id']] = s['cart'].get(p['id'], 0) + 1
    resp = redirect(safe_return(request.form.get('return'), '/cart'), 303)
    if sid:
        set_session_cookie(resp, sid)
    return resp


@route('GET', '/checkout', '/checkout')
def checkout_form():
    fc('0')
    return redirect('/cart', 303)


@route('POST', '/checkout', '/checkout')
def checkout():
    s = session()
    fc('0')
    if not s or not s['cart']:
        return redirect('/cart', 303)
    lines = list(s['cart'].items())
    found = {p['id']: p for p in query([i for i, _ in lines])}
    with lock:
        order = {'number': 1000 + len(s['orders']) + 1, 'items': sum(q for _, q in lines),
                 'total': money(sum(cents(found[i]['price']) * q for i, q in lines))}
        s['orders'].append(order)
        s['cart'].clear()
    return html(pages['checkout'], {'title': 'Thank you', **order, 'beaconPage': 'checkout'})


# -- origin-driven invalidation (§8)
def invalidate(edge, tag):
    req = urllib.request.Request(f"{edge}/frontcache-io?action=invalidate&filter={quote(tag)}",
                                 headers={'Authorization': f'Bearer {FC_API_KEY}'})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return {'url': edge, 'ok': True, 'status': r.status}
    except urllib.error.HTTPError as e:
        return {'url': edge, 'ok': False, 'status': e.code}
    except Exception as e:  # unreachable, refused, timed out: reported, not fatal
        return {'url': edge, 'ok': False, 'error': str(getattr(e, 'reason', e))}


@route('POST', '/admin/price', '/admin/price')
def admin_price():
    data = body()
    p = products.get(to_id(data.get('id')))
    price = str(data.get('price', ''))
    fc('0')
    if not p or not re.fullmatch(r'\d{1,6}(\.\d{1,2})?', price, re.ASCII):
        return jsonify(error='expected id (an existing product) and price (e.g. 19.99)'), 400
    query([p['id']])
    p['price'] = money(cents(price))
    tag = f"product-{p['id']}"
    # Every edge at once, each with its own 5 s timeout; one that fails does not fail the request.
    with ThreadPoolExecutor(max_workers=len(EDGE_URLS) or 1) as pool:
        edges = list(pool.map(lambda edge: invalidate(edge, tag), EDGE_URLS))
    return jsonify(id=p['id'], price=p['price'], tag=tag, edges=edges)


# -- the rest
@route('GET', '/robots.txt', '/robots.txt')
def robots():
    fc('1d')
    return text('User-agent: *\nDisallow: /no-crawl/\n')


@app.get('/static/<path:name>')
def static_file(name):
    count('GET /static/*')  # a missing file is then also counted as not found, as in the reference
    resp = send_from_directory(ROOT / 'static', name, etag=False, conditional=False)
    resp.headers.pop('Last-Modified', None)  # no validators, so the edge never gets a 304
    fc('30d')
    return resp


# Instrumentation (§6): never counted, never subject to chaos, and never reachable through the
# edge (a guard rule answers 404 there).
@app.get('/health')
def health():
    return text('ok\n')


@app.get('/origin/stats')
def origin_stats():
    with lock:
        return jsonify({**stats, 'chaos': chaos})


@app.post('/origin/stats/reset')
def origin_stats_reset():
    with lock:
        reset_stats()
        return jsonify({**stats, 'chaos': chaos})


@app.get('/origin/chaos')
def origin_chaos():
    return jsonify(chaos)


@app.post('/origin/chaos')
def set_origin_chaos():
    global chaos
    data = body()
    mode, path = data.get('mode'), data.get('path') or '/'
    if mode not in ('ok', 'slow', 'error', 'down'):
        return jsonify(error='mode is one of ok, slow, error, down'), 400
    if not isinstance(path, str) or not path.startswith('/'):
        return jsonify(error='path is a prefix starting with /'), 400
    try:
        ms = int(data.get('ms', 3000))
    except (TypeError, ValueError):
        ms = 3000
    chaos = {'mode': mode, 'ms': (ms if ms >= 0 else 3000) if mode == 'slow' else 0, 'path': path}
    return jsonify(chaos)


# Anything else - including the honeypot's /no-crawl/, which a guard rule answers at the edge.
# A known path with another method (POST /) is no route either: 404, not 405.
@app.errorhandler(404)
@app.errorhandler(405)
def no_route(e):
    count('* (not found)')
    return not_found()


print(f"Edge Supply origin ({LANG}) on :{PORT}, ORIGIN_DELAY_MS={DELAY_MS:g}, "
      f"COMBINE={'on' if COMBINE else 'off'}, edges {', '.join(EDGE_URLS)}", flush=True)
