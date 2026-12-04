// Edge Supply - the Node origin, and the reference implementation of ../../SPEC.md.
//
// Everything a reader would recognise from their own app lives here: routing, the session and
// cart, and the response headers that tell Frontcache what to cache. The markup is in
// ../../templates and the catalogue in ../../data, shared with every other origin language, so
// this file holds only what is per language. Section numbers (§) are SPEC.md's.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const Mustache = require('mustache');

// ---- configuration (§2) ---------------------------------------------------------------------
const ROOT = path.resolve(process.env.SHOP_ROOT || path.join(__dirname, '..', '..'));
const PORT = Number(process.env.PORT || 8000);
const DELAY_MS = Number(process.env.ORIGIN_DELAY_MS ?? 150);
const SEARCH_DELAY_MS = 800;
const EDGE_URLS = (process.env.EDGE_URLS || 'http://edge:9080').split(',').map((s) => s.trim()).filter(Boolean);
const FC_API_KEY = process.env.FC_API_KEY || 'CHANGE_ME';
const COMBINE = (process.env.COMBINE || 'on').toLowerCase() !== 'off';
const LANG = 'node';
const SESSION_COOKIE = 'shop_session';

// ---- templates and data (§3) ----------------------------------------------------------------
function loadDir(dir) {
  const out = {};
  for (const f of fs.readdirSync(path.join(ROOT, 'templates', dir))) {
    if (f.endsWith('.mustache')) out[f.slice(0, -'.mustache'.length)] = fs.readFileSync(path.join(ROOT, 'templates', dir, f), 'utf8');
  }
  return out;
}
const pages = loadDir('pages');
const fragments = loadDir('fragments');
const partials = loadDir('partials');

const catalogue = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'products.json'), 'utf8'));
const categories = catalogue.categories;
const products = new Map(catalogue.products.map((p) => [p.id, { ...p, specs: { ...p.specs } }]));

// ---- instrumentation (§6) -------------------------------------------------------------------
let stats;
function resetStats() {
  stats = { lang: LANG, since: new Date().toISOString(), requests: {}, queries: 0, combine: { batches: 0, parts: 0 }, beacons: 0 };
}
resetStats();
let chaos = { mode: 'ok', ms: 0, path: '/' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One "database query": what makes an origin render cost something on a laptop. Every route that
// reads the catalogue calls it exactly once, whatever the number of products it reads (§6.1).
async function query(ids) {
  stats.queries++;
  if (DELAY_MS > 0) await sleep(DELAY_MS);
  return ids.map((id) => products.get(id)).filter(Boolean);
}

// ---- helpers --------------------------------------------------------------------------------
function rendered() {
  const t = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}.${p(t.getUTCMilliseconds(), 3)} by ${LANG}`;
}

function cents(price) { return Math.round(Number(price) * 100); }
function money(c) { return (c / 100).toFixed(2); }
function initials(name) { return name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase(); }
function categoryName(slug) { return (categories.find((c) => c.slug === slug) || {}).name; }

// The cache contract (§4): what the edge may do with this response.
function fc(res, maxage, tags, refresh) {
  res.set('x-frontcache-component-maxage', maxage);
  if (tags) res.set('x-frontcache-component-tags', tags);
  if (refresh) res.set('x-frontcache-component-refresh', refresh);
}

function html(res, template, view, status = 200) {
  res.status(status).type('text/html; charset=utf-8').send(Mustache.render(template, { rendered: rendered(), combine: COMBINE, ...view }, partials));
}

function notFound(res) {
  fc(res, '0');
  html(res, pages['not-found'], { title: 'Not found', beaconPage: 'not-found' }, 404);
}

function productView(p) {
  return { id: p.id, name: p.name, price: p.price, color: p.color, initials: initials(p.name), category: p.category };
}

function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// A relative path on this site, or '/' - never a redirect to somewhere else.
function safeReturn(v, fallback = '/') {
  return typeof v === 'string' && /^\/(?![/\\])/.test(v) ? v : fallback;
}

// ---- sessions (§5): in memory, any name, no password ----------------------------------------
const sessions = new Map();
function session(req) {
  const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  return id ? sessions.get(id) : undefined;
}

// ---- the app --------------------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.disable('etag');
app.set('query parser', 'simple');
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

// Count every request by its route (§6.1), and apply chaos (§6.2) to everything under chaos.path
// but the instrumentation itself and the health check.
function route(method, pattern, name, handler) {
  const key = `${method.toUpperCase()} ${name}`;
  app[method](pattern, async (req, res, next) => {
    stats.requests[key] = (stats.requests[key] || 0) + 1;
    try {
      if (req.path.startsWith(chaos.path)) {
        if (chaos.mode === 'slow') await sleep(chaos.ms);
        if (chaos.mode === 'error') { res.status(500).type('text/plain').send('chaos: error\n'); return; }
        if (chaos.mode === 'down') { req.socket.destroy(); return; }
      }
      await handler(req, res, next);
    } catch (e) { next(e); }
  });
}

// -- pages
route('get', '/', '/', async (req, res) => {
  const featured = categories.flatMap((c) => catalogue.products.filter((p) => p.category === c.slug).slice(0, 2).map((p) => p.id));
  await query(featured);
  fc(res, '10m', 'home');
  html(res, pages.home, { title: 'Home', beaconPage: 'home', featured: featured.map((id) => ({ id })), categories });
});

route('get', '/c/:category', '/c/{category}', async (req, res) => {
  const slug = req.params.category;
  if (!categoryName(slug)) return notFound(res);
  const ids = catalogue.products.filter((p) => p.category === slug).map((p) => p.id);
  await query(ids);
  fc(res, 'bot:1d, guest:10m', `category-${slug}`);
  html(res, pages.category, { title: categoryName(slug), name: categoryName(slug), count: ids.length, products: ids.map((id) => ({ id })), beaconPage: `category-${slug}` });
});

route('get', '/p/:id', '/p/{id}', async (req, res) => {
  const [p] = await query([Number(req.params.id)]);
  if (!p || String(p.id) !== req.params.id) return notFound(res);
  fc(res, 'bot:30d, guest:1h', `product-${p.id}`, 'soft');
  html(res, pages.product, { title: p.name, ...productView(p), categoryName: categoryName(p.category), beaconPage: `product-${p.id}` });
});

route('get', '/search', '/search', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  await sleep(SEARCH_DELAY_MS);
  stats.queries++;
  const needle = q.toLowerCase();
  const results = needle ? catalogue.products.filter((p) => p.name.toLowerCase().includes(needle)).slice(0, 24) : [];
  fc(res, '0');
  html(res, pages.search, { title: 'Search', q, hasQuery: q !== '', count: results.length, results: results.map((p) => ({ id: p.id })), beaconPage: 'search' });
});

// -- fragments
route('get', '/fragments/header', '/fragments/header', async (req, res) => {
  fc(res, '1d', 'layout');
  html(res, fragments.header, { categories });
});

route('get', '/fragments/greeting', '/fragments/greeting', async (req, res) => {
  const s = session(req);
  fc(res, '0');
  html(res, fragments.greeting, { signedIn: !!s, name: s && s.name });
});

route('get', '/fragments/cart-badge', '/fragments/cart-badge', async (req, res) => {
  const s = session(req);
  const count = s ? [...s.cart.values()].reduce((a, b) => a + b, 0) : 0;
  fc(res, '0');
  html(res, fragments['cart-badge'], { count });
});

route('get', '/fragments/product-card', '/fragments/product-card', async (req, res) => {
  if (req.query['fc-combine'] !== undefined) return combinedProductCards(req, res);
  const [p] = await query([Number(req.query.id)]);
  if (!p) { fc(res, '0'); res.status(404).type('text/plain').send('no such product\n'); return; }
  fc(res, '1h', `product-${p.id}`);
  html(res, fragments['product-card'], productView(p));
});

// Include combining (§7; include-combining.md §4-§5): N cards, one origin request, ONE query.
async function combinedProductCards(req, res) {
  const n = Number(req.query['fc-parts']);
  if (req.query['fc-combine'] !== '1' || !Number.isInteger(n) || n < 1 || n > 100) {
    res.status(400).type('text/plain').send('bad combined request\n');
    return;
  }
  const qs = [];
  for (let i = 0; i < n; i++) {
    const q = req.query[`fc-part-${i}`];
    if (typeof q !== 'string') { res.status(400).type('text/plain').send(`missing fc-part-${i}\n`); return; }
    qs.push(q);
  }
  const ids = qs.map((q) => Number(new URLSearchParams(q).get('id')));
  const found = new Map((await query(ids)).map((p) => [p.id, p]));
  stats.combine.batches++;
  stats.combine.parts += n;
  const stamp = rendered();
  const parts = qs.map((q, i) => {
    const p = found.get(ids[i]);
    if (!p) return { q, status: 404, headers: {}, body: '' };
    return {
      q,
      status: 200,
      headers: {
        'Content-Type': ['text/html; charset=utf-8'],
        'x-frontcache-component-maxage': ['1h'],
        'x-frontcache-component-tags': [`product-${p.id}`],
      },
      body: Mustache.render(fragments['product-card'], { rendered: stamp, ...productView(p) }, partials),
    };
  });
  res.set('x-frontcache-combine', '1').type('application/json; charset=utf-8').send(JSON.stringify({ v: 1, parts }));
}

route('get', '/fragments/stock', '/fragments/stock', async (req, res) => {
  const [p] = await query([Number(req.query.id)]);
  if (!p) { fc(res, '0'); res.status(404).type('text/plain').send('no such product\n'); return; }
  // soft: once the 10 s are up, the edge keeps serving the old line while ONE request refreshes it
  fc(res, '10s', `stock-${p.id}`, 'soft');
  html(res, fragments.stock, { stock: p.stock, out: p.stock === 0, low: p.stock > 0 && p.stock <= 5, plenty: p.stock > 5 });
});

route('get', '/fragments/specs', '/fragments/specs', async (req, res) => {
  const [p] = await query([Number(req.query.id)]);
  if (!p) { fc(res, '0'); res.status(404).type('text/plain').send('no such product\n'); return; }
  fc(res, '30d', `product-${p.id}`);
  html(res, fragments.specs, { name: p.name, price: p.price, ...p.specs });
});

route('get', '/fragments/promo', '/fragments/promo', async (req, res) => {
  fc(res, '1d', 'promo');
  html(res, fragments.promo, {});
});

route('get', '/fragments/beacon', '/fragments/beacon', async (req, res) => {
  stats.beacons++;
  fc(res, '0');
  res.type('text/plain').send('');
});

// -- sign-in (§5)
route('get', '/login', '/login', async (req, res) => {
  fc(res, '0');
  html(res, pages.login, { title: 'Sign in', returnTo: safeReturn(req.query.return, '/account'), beaconPage: 'login' });
});

route('post', '/login', '/login', async (req, res) => {
  const name = String((req.body && req.body.name) || '').trim().slice(0, 40);
  const returnTo = safeReturn(req.body && req.body.return, '/account');
  fc(res, '0');
  if (!name) {
    html(res, pages.login, { title: 'Sign in', returnTo, error: 'Any name will do, but it cannot be empty.', beaconPage: 'login' }, 400);
    return;
  }
  const id = crypto.randomBytes(16).toString('hex');
  sessions.set(id, { name, cart: new Map(), orders: [] });
  res.cookie(SESSION_COOKIE, id, { path: '/', httpOnly: true, sameSite: 'lax' });
  res.redirect(303, returnTo);
});

route('post', '/logout', '/logout', async (req, res) => {
  const id = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (id) sessions.delete(id);
  fc(res, '0');
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.redirect(303, '/');
});

route('get', '/account', '/account', async (req, res) => {
  const s = session(req);
  fc(res, '0');
  if (!s) { res.redirect(302, `/login?return=${encodeURIComponent('/account')}`); return; }
  html(res, pages.account, { title: 'Account', name: s.name, hasOrders: s.orders.length > 0, orders: s.orders, beaconPage: 'account' });
});

// -- cart (§5)
route('get', '/cart', '/cart', async (req, res) => {
  const s = session(req);
  const lines = s ? [...s.cart.entries()] : [];
  const found = lines.length ? new Map((await query(lines.map(([id]) => id))).map((p) => [p.id, p])) : new Map();
  const items = lines.filter(([id]) => found.has(id)).map(([id, qty]) => {
    const p = found.get(id);
    return { id, name: p.name, qty, price: p.price, lineTotal: money(cents(p.price) * qty) };
  });
  const total = money(items.reduce((sum, i) => sum + cents(i.price) * i.qty, 0));
  fc(res, '0');
  html(res, pages.cart, { title: 'Cart', empty: items.length === 0, items, total, beaconPage: 'cart' });
});

route('post', '/cart/add', '/cart/add', async (req, res) => {
  const id = Number(req.body && req.body.id);
  fc(res, '0');
  if (!products.has(id)) { res.status(400).type('text/plain').send('no such product\n'); return; }
  let s = session(req);
  if (!s) {
    // A visitor who adds to the cart gets a session: the demo's "guest checkout".
    const sid = crypto.randomBytes(16).toString('hex');
    s = { name: 'guest', cart: new Map(), orders: [] };
    sessions.set(sid, s);
    res.cookie(SESSION_COOKIE, sid, { path: '/', httpOnly: true, sameSite: 'lax' });
  }
  s.cart.set(id, (s.cart.get(id) || 0) + 1);
  res.redirect(303, safeReturn(req.body.return, '/cart'));
});

route('get', '/checkout', '/checkout', async (req, res) => {
  fc(res, '0');
  res.redirect(303, '/cart');
});

route('post', '/checkout', '/checkout', async (req, res) => {
  const s = session(req);
  fc(res, '0');
  if (!s || s.cart.size === 0) { res.redirect(303, '/cart'); return; }
  const found = new Map((await query([...s.cart.keys()])).map((p) => [p.id, p]));
  let totalCents = 0;
  let count = 0;
  for (const [id, qty] of s.cart) { totalCents += cents(found.get(id).price) * qty; count += qty; }
  const order = { number: 1000 + s.orders.length + 1, items: count, total: money(totalCents) };
  s.orders.push(order);
  s.cart.clear();
  html(res, pages.checkout, { title: 'Thank you', ...order, beaconPage: 'checkout' });
});

// -- origin-driven invalidation (§8)
route('post', '/admin/price', '/admin/price', async (req, res) => {
  const id = Number(req.body && req.body.id);
  const raw = String((req.body && req.body.price) ?? '');
  fc(res, '0');
  const p = products.get(id);
  if (!p || !/^\d{1,6}(\.\d{1,2})?$/.test(raw)) {
    res.status(400).json({ error: 'expected id (an existing product) and price (e.g. 19.99)' });
    return;
  }
  await query([id]);
  p.price = money(cents(raw));
  const tag = `product-${id}`;
  const edges = await Promise.all(EDGE_URLS.map(async (edge) => {
    try {
      const r = await fetch(`${edge}/frontcache-io?action=invalidate&filter=${encodeURIComponent(tag)}`, {
        headers: { Authorization: `Bearer ${FC_API_KEY}` },
        signal: AbortSignal.timeout(5000),
      });
      return { url: edge, ok: r.ok, status: r.status };
    } catch (e) {
      return { url: edge, ok: false, error: e.message };
    }
  }));
  res.json({ id, price: p.price, tag, edges });
});

// -- the rest
route('get', '/robots.txt', '/robots.txt', async (req, res) => {
  fc(res, '1d');
  res.type('text/plain').send('User-agent: *\nDisallow: /no-crawl/\n');
});

app.use('/static', (req, res, next) => {
  stats.requests['GET /static/*'] = (stats.requests['GET /static/*'] || 0) + 1;
  next();
}, express.static(path.join(ROOT, 'static'), {
  etag: false,
  lastModified: false,
  setHeaders: (res) => fc(res, '30d'),
}));

// Instrumentation (§6): never counted, never subject to chaos, and never reachable through the
// edge (a guard rule answers 404 there).
app.get('/health', (req, res) => res.type('text/plain').send('ok\n'));
app.get('/origin/stats', (req, res) => res.json({ ...stats, chaos }));
app.post('/origin/stats/reset', (req, res) => { resetStats(); res.json({ ...stats, chaos }); });
app.get('/origin/chaos', (req, res) => res.json(chaos));
app.post('/origin/chaos', (req, res) => {
  const mode = req.body && req.body.mode;
  if (!['ok', 'slow', 'error', 'down'].includes(mode)) { res.status(400).json({ error: 'mode is one of ok, slow, error, down' }); return; }
  const chaosPath = (req.body && req.body.path) ?? '/';
  if (typeof chaosPath !== 'string' || !chaosPath.startsWith('/')) { res.status(400).json({ error: 'path is a prefix starting with /' }); return; }
  const ms = Number((req.body && req.body.ms) ?? 3000);
  chaos = { mode, ms: mode === 'slow' ? (Number.isFinite(ms) && ms >= 0 ? ms : 3000) : 0, path: chaosPath };
  res.json(chaos);
});

// Anything else - including the honeypot's /no-crawl/, which a guard rule answers at the edge.
app.use((req, res) => {
  stats.requests['* (not found)'] = (stats.requests['* (not found)'] || 0) + 1;
  notFound(res);
});

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  res.status(500).type('text/plain').send('origin error\n');
});

const server = app.listen(PORT, () => {
  console.log(`Edge Supply origin (${LANG}) on :${PORT}, ORIGIN_DELAY_MS=${DELAY_MS}, COMBINE=${COMBINE ? 'on' : 'off'}, edges ${EDGE_URLS.join(', ')}`);
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)));
