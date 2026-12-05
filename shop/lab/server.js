// Edge Supply - the lab: the tutorial's demo in a browser, for a screen-share with no terminal.
//
//   docker compose --profile lab up -d --wait        then open http://localhost:8090
//
// One page, five panels, each standing in for chapters of ../tutorial: send a request through the edge
// as a browser, a crawler or an impostor (Request); switch the origin's chaos (Origin); change a price
// and see which fragments come back fresh (Invalidate); start and stop the traffic simulator's actors
// (Actors); and watch the numbers every chapter ends on (Numbers).
//
// It adds no behaviour of its own. Every button is a request a chapter already makes - to the edge, to
// the origin's /origin/* or to the edge's management API - and every actor is ../traffic/actors.js,
// run by the k6 binary this image carries, one process per actor, stopped with SIGINT so it prints the
// same table `docker compose run traffic` does. So the .hurl suite stays the one oracle, and the lab is
// the same whatever SHOP_LANG is: it only talks HTTP. It gets no Docker socket.
//
// Plain Node, no dependencies: node:http for the requests, because fetch() adds Sec-Fetch-Mode and
// Accept-Language to every request, and those two headers are exactly what chapter 15 is about.
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

// ---- configuration ---------------------------------------------------------------------------
const PORT = Number(process.env.PORT || 8090);
// The edge as a client on the compose network reaches it: the address the edge sees is this
// container's own, a private one - so /admin/ lets it through (conf/admins.txt), like the tests' {{edge}}.
const EDGE = new URL(process.env.EDGE_URL || 'http://edge-direct:9080');
const ORIGIN = new URL(process.env.ORIGIN_URL || 'http://origin:8000');
const API_KEY = process.env.FC_API_KEY || 'CHANGE_ME';
const K6 = process.env.K6 || 'k6';
const ACTORS_SCRIPT = process.env.ACTORS_SCRIPT || '/traffic/actors.js';
const CATALOGUE = process.env.CATALOGUE || '/data/products.json';
const PUBLIC = path.join(__dirname, 'public');

const catalogue = JSON.parse(fs.readFileSync(CATALOGUE, 'utf8'));
const products = new Map(catalogue.products.map((p) => [p.id, p]));
const CATEGORIES = catalogue.categories.map((c) => c.slug);

// ---- talking to the edge and the origin --------------------------------------------------------
const agent = new http.Agent({ keepAlive: true, maxSockets: 16 });

// One HTTP request, never thrown: a refused or closed connection (chaos `down`) is status 0.
function call(base, method, target, headers = {}, body) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const ms = () => Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10;
    const fail = (e) => resolve({ status: 0, error: e.message, headers: {}, body: '', ms: ms() });
    let req;
    try {
      req = http.request({
        host: base.hostname,
        port: base.port || 80,
        method,
        path: target,
        agent,
        timeout: 30000,
        headers: body === undefined ? headers : { ...headers, 'Content-Length': Buffer.byteLength(body) },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', fail);
        res.on('end', () => resolve({
          status: res.statusCode, headers: res.headers, rawHeaders: res.rawHeaders,
          body: Buffer.concat(chunks).toString('utf8'), ms: ms(),
        }));
      });
    } catch (e) { // an invalid path or header value
      fail(e);
      return;
    }
    req.on('timeout', () => req.destroy(new Error('no answer in 30 s')));
    req.on('error', fail);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const json = (r) => { try { return JSON.parse(r.body); } catch { return null; } };
const mgmt = (action) => call(EDGE, 'GET', `/frontcache-io?action=${action}`, { Authorization: `Bearer ${API_KEY}` });

// ---- who the request claims to be (chapters 3, 15) ---------------------------------------------
// The same headers the simulator and the tests send for each.
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const PERSONAS = {
  browser: {
    'User-Agent': CHROME, Accept: ACCEPT_HTML, 'Accept-Language': 'en-US,en;q=0.9',
    'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Site': 'same-origin',
  },
  googlebot: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', Accept: ACCEPT_HTML },
  // Chrome's User-Agent, without the Sec-Fetch-* headers Chrome sends: bots.conf's `impostor`.
  impostor: { 'User-Agent': CHROME, Accept: ACCEPT_HTML, 'Accept-Language': 'en-US,en;q=0.9' },
  script: { 'User-Agent': 'curl/8.11.1', Accept: '*/*' },
};

// ---- the lab's one shopper: a session cookie, kept here (chapters 2, 4, 12) ----------------------
const SESSION_COOKIE = 'shop_session';
let session = null; // { name, value }

function takeCookie(res, name) {
  for (const c of [].concat(res.headers['set-cookie'] || [])) {
    const m = /^shop_session=([^;]*)/.exec(c);
    if (!m) continue;
    const gone = !m[1] || /max-age=0/i.test(c) || /expires=Thu, 01 Jan 1970/i.test(c);
    session = gone ? null : { name: name || (session && session.name) || 'you', value: m[1] };
  }
}

// A request to the edge as `as`, with the session cookie when there is one. Redirects are not
// followed: a guard's 302 (chapter 12) or 301 (chapter 11) is the answer the chapter is about.
async function edgeRequest({ method = 'GET', target, as = 'browser', form, cookie = true, name }) {
  const headers = { ...PERSONAS[as] };
  if (cookie && session) headers.Cookie = `${SESSION_COOKIE}=${session.value}`;
  let body;
  if (method === 'POST') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = form || '';
  }
  const res = await call(EDGE, method, target, headers, body);
  if (cookie) takeCookie(res, name);
  return { res, sent: headers };
}

// ---- reading an answer: the trace lines and what the page shows ------------------------------------
// x-frontcache-trace-request.<position>: outcome, kind, source, ms, bytes, "url", node, client type,
// then quoted extras (the bots.conf rule and the visitor type). tutorial/README.md explains the line.
function traceOf(headers) {
  const out = [];
  for (const [name, value] of Object.entries(headers)) {
    const m = /^x-frontcache-trace-request\.([\d.]+)$/.exec(name);
    if (!m) continue;
    const tokens = [...String(value).matchAll(/"([^"]*)"|(\S+)/g)].map((t) => (t[1] !== undefined ? t[1] : t[2]));
    const [outcome, kind, source, ms, bytes, url, node, client, ...extra] = tokens;
    let urlPath = url;
    try { const u = new URL(url); urlPath = u.pathname + u.search; } catch { /* keep it as it is */ }
    out.push({ position: m[1], line: String(value), outcome, kind, source, ms: Number(ms), bytes: Number(bytes), url: urlPath, node, client, extra });
  }
  const key = (p) => p.split('.').map(Number);
  return out.sort((a, b) => {
    const x = key(a.position), y = key(b.position);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (x[i] ?? -1) - (y[i] ?? -1);
    return 0;
  });
}

const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/\s+/g, ' ').trim();
function pageShows(body) {
  const first = (re) => { const m = re.exec(body); return m ? text(m[1]) : null; };
  return {
    title: first(/<title>([\s\S]*?)<\/title>/),
    heading: first(/<h1>([\s\S]*?)<\/h1>/),
    price: first(/class="price big">([\s\S]*?)<\/p>/),
    greeting: first(/<span class="greeting">([\s\S]*?)<small/),
    cart: first(/<a class="cart-badge"[^>]*>([\s\S]*?)<\/a>/),
    promo: body.includes('class="promo"'),
    specs: body.includes('class="specs"'),
  };
}

const SHOWN_HEADERS = /^(x-frontcache-(?!trace-request)|location$|cache-control$|retry-after$|content-type$|set-cookie$)/;
function describe(res) {
  const headers = [];
  const raw = res.rawHeaders || [];
  for (let i = 0; i < raw.length; i += 2) if (SHOWN_HEADERS.test(raw[i].toLowerCase())) headers.push([raw[i].toLowerCase(), raw[i + 1]]);
  return {
    status: res.status,
    error: res.error,
    ms: res.ms,
    bytes: Buffer.byteLength(res.body || ''),
    trace: traceOf(res.headers),
    headers,
    shows: pageShows(res.body || ''),
    body: (res.body || '').slice(0, 65536),
  };
}

// ---- the actors: the simulator's k6 script, one process each (chapters 11-18, 23) ----------------
// k6 2.x cannot pause a running scenario, so an actor is a process: started when its button is
// pressed, stopped with SIGINT, which makes k6 end the run, run its teardown (the sale's merchant puts
// the prices back) and print the summary. Its REST API, on a port of its own on 127.0.0.1, gives the
// live counts meanwhile.
const ACTORS = ['shoppers', 'googlebot', 'scraper', 'search-flood', 'stuffer', 'scanner', 'impostor'];
const RUNNABLE = [...ACTORS, 'sale'];
const runs = new Map(); // name -> { proc, port, started, via, sale, out, err }
const last = new Map(); // name -> { summary, ended, code, via }

function startActor(name, { via = 'cdn', sale = 'camping' } = {}) {
  if (runs.has(name)) return;
  const args = ['run', '--quiet', '--address', `127.0.0.1:${6565 + RUNNABLE.indexOf(name)}`,
    '--env', `ACTORS=${name}`, '--env', 'LAB=1', '--env', `VIA=${via}`, '--env', 'DURATION=24h'];
  if (name === 'sale') args.push('--env', `SALE=${sale}`);
  if (process.env.SHOPPERS) args.push('--env', `SHOPPERS=${process.env.SHOPPERS}`);
  args.push(ACTORS_SCRIPT);
  const proc = spawn(K6, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, K6_NO_USAGE_REPORT: 'true' } });
  const run = { proc, port: 6565 + RUNNABLE.indexOf(name), started: new Date().toISOString(), via, sale: name === 'sale' ? sale : undefined, out: '', err: '' };
  proc.stdout.on('data', (d) => { run.out += d; });
  proc.stderr.on('data', (d) => { run.err = (run.err + d).slice(-4000); });
  run.exited = new Promise((resolve) => proc.on('close', (code) => {
    runs.delete(name);
    const summary = run.out.trim() || run.err.replace(/time="[^"]*" level=\w+ msg=/g, '').trim();
    last.set(name, { summary, ended: new Date().toISOString(), code, via, sale: run.sale });
    resolve();
  }));
  proc.on('error', (e) => { run.err += e.message; });
  runs.set(name, run);
}

async function stopActor(name) {
  const run = runs.get(name);
  if (!run) return;
  run.proc.kill('SIGINT');
  const killer = setTimeout(() => run.proc.kill('SIGKILL'), 20000);
  await run.exited;
  clearTimeout(killer);
}

// The counters actors.js keeps per actor and answer class (`<actor>_<class>`), from k6's REST API.
const COUNTED = [...ACTORS, 'merchant'];
const CLASSES = ['2xx', '3xx', '403', '404', '429', '4xx', '5xx', 'failed'];
async function liveCounts(run) {
  const res = await call(new URL(`http://127.0.0.1:${run.port}`), 'GET', '/v1/metrics');
  const body = json(res);
  if (!body || !Array.isArray(body.data)) return null;
  const counts = {};
  let fromCache = null;
  for (const m of body.data) {
    if (m.id === 'from_cache') fromCache = m.attributes.sample.rate;
    const hit = /^(.+)_(2xx|3xx|403|404|429|4xx|5xx|failed)$/.exec(m.id);
    if (!hit) continue;
    const actor = hit[1].replace(/_/g, '-');
    if (!COUNTED.includes(actor)) continue; // k6's own metrics, http_req_failed and the like
    counts[actor] = counts[actor] || Object.fromEntries(CLASSES.map((c) => [c, 0]));
    counts[actor][hit[2]] = m.attributes.sample.count || 0;
  }
  return { counts, fromCache };
}

// ---- the numbers: the origin's counters and the edge's metrics (every chapter) --------------------
function parseProm(body) {
  const out = [];
  for (const line of body.split('\n')) {
    const m = /^([a-zA-Z_:][\w:]*)(?:\{([^}]*)\})?\s+(\S+)/.exec(line);
    if (!m) continue;
    const labels = Object.fromEntries([...(m[2] || '').matchAll(/(\w+)="([^"]*)"/g)].map((l) => [l[1], l[2]]));
    out.push({ name: m[1], labels, value: Number(m[3]) });
  }
  return out;
}

async function edgeNumbers() {
  const res = await call(EDGE, 'GET', '/fc-metrics', { Authorization: `Bearer ${API_KEY}` });
  if (res.status !== 200) return { error: res.error || `/fc-metrics answered ${res.status}` };
  const edge = { cacheReads: { hit: 0, miss: 0 }, visitors: {}, guard: {}, breakers: [] };
  for (const { name, labels, value } of parseProm(res.body)) {
    if (name === 'frontcache_cache_reads_total') edge.cacheReads[labels.result] = (edge.cacheReads[labels.result] || 0) + value;
    else if (name === 'frontcache_visitor_requests_total') edge.visitors[labels.type] = value;
    else if (name === 'frontcache_guard_actions_total' && labels.result !== 'allowed') {
      edge.guard[labels.name] = { ...(edge.guard[labels.name] || {}), [labels.result]: value };
    } else if (name === 'frontcache_resilience4j_circuitbreaker_state' && value === 1) {
      edge.breakers.push({ name: labels.name, state: labels.state });
    }
  }
  return edge;
}

async function originNumbers() {
  const res = await call(ORIGIN, 'GET', '/origin/stats');
  return json(res) || { error: res.error || `/origin/stats answered ${res.status}` };
}

let stateCache = null;
async function state() {
  // several open tabs poll once a second each; one round of requests serves them all
  if (stateCache && Date.now() - stateCache.at < 500) return stateCache.value;
  const [origin, edge, live] = await Promise.all([
    originNumbers(), edgeNumbers(),
    Promise.all([...runs.entries()].map(async ([name, run]) => [name, await liveCounts(run)])),
  ]);
  const actors = {};
  for (const name of RUNNABLE) {
    const run = runs.get(name);
    actors[name] = {
      running: !!run,
      started: run ? run.started : undefined,
      via: run ? run.via : undefined,
      sale: run ? run.sale : undefined,
      last: last.get(name) || null,
    };
  }
  for (const [name, l] of live) {
    if (!l) continue;
    actors[name].fromCache = l.fromCache;
    // a sale is every actor in one process: its counts go to each actor's row, marked as the sale's
    for (const [actor, counts] of Object.entries(l.counts)) {
      if (!actors[actor]) actors[actor] = { running: false, last: null };
      actors[actor].counts = counts;
      if (name === 'sale') actors[actor].inSale = true;
    }
  }
  const value = { time: new Date().toISOString(), origin, edge, actors, session: session ? { name: session.name } : null };
  stateCache = { at: Date.now(), value };
  return value;
}

// ---- the lab's API ---------------------------------------------------------------------------------
const MODES = ['ok', 'slow', 'error', 'down'];
const validTarget = (t) => typeof t === 'string' && /^\/(?!\/)[\x21-\x7e]*$/.test(t) && t.length <= 2048;

const api = {
  'GET /api/catalogue': () => ({
    categories: catalogue.categories,
    products: catalogue.products.map(({ id, name, category, price }) => ({ id, name, category, price })),
  }),

  'GET /api/state': () => state(),

  // Request: one request through the edge (chapters 1-4, 12, 15)
  'POST /api/request': async (b) => {
    const method = b.method === 'POST' ? 'POST' : 'GET';
    if (!validTarget(b.path)) return [400, { error: 'a path on the store, starting with /' }];
    const as = PERSONAS[b.as] ? b.as : 'browser';
    const form = typeof b.form === 'string' ? b.form : '';
    // a sign-in sent from here names the shopper, as the form does
    const name = method === 'POST' && b.path.startsWith('/login') ? new URLSearchParams(form).get('name') : undefined;
    const { res, sent } = await edgeRequest({ method, target: b.path, as, form, name });
    return { request: { method, path: b.path, as, sent }, ...describe(res), session: session ? { name: session.name } : null };
  },

  // the lab's shopper signs in (POST /login, as chapter 2 does) or out (POST /logout)
  'POST /api/session': async (b) => {
    if (b.signedIn) {
      const name = (typeof b.name === 'string' && b.name.trim().slice(0, 40)) || 'Sam';
      session = null;
      const { res } = await edgeRequest({ method: 'POST', target: '/login', form: new URLSearchParams({ name, return: '/' }).toString(), name });
      return { status: res.status, session: session ? { name: session.name } : null };
    }
    const { res } = await edgeRequest({ method: 'POST', target: '/logout' });
    session = null;
    return { status: res.status, session: null };
  },

  // Origin: the chaos switch (chapters 6, 9)
  'GET /api/chaos': async () => json(await call(ORIGIN, 'GET', '/origin/chaos')),
  'POST /api/chaos': async (b) => {
    if (!MODES.includes(b.mode)) return [400, { error: `mode is one of ${MODES.join(', ')}` }];
    const body = { mode: b.mode };
    if (b.mode === 'slow') body.ms = Math.max(0, Math.min(60000, Number(b.ms) || 3000));
    if (typeof b.path === 'string' && b.path.startsWith('/')) body.path = b.path;
    const res = await call(ORIGIN, 'POST', '/origin/chaos', { 'Content-Type': 'application/json' }, JSON.stringify(body));
    return [res.status || 502, json(res) || { error: res.error || res.body }];
  },

  // the three commands of almost every chapter (tutorial/README.md, "Before you start")
  'POST /api/cache/empty': async () => {
    const res = await mgmt('invalidate&filter=*');
    return [res.status || 502, { status: res.status, error: res.error }];
  },
  'POST /api/stats/reset': async () => {
    const res = await call(ORIGIN, 'POST', '/origin/stats/reset');
    return [res.status || 502, json(res) || { error: res.error }];
  },

  // Invalidate: chapter 5 - warm the product's pages, change its price, ask for them again
  'POST /api/price': async (b) => {
    const p = products.get(Number(b.id));
    if (!p) return [400, { error: 'no such product' }];
    const price = String(b.price === undefined ? p.price : b.price).trim();
    if (!/^\d{1,6}(\.\d{1,2})?$/.test(price)) return [400, { error: 'a price like 19.99' }];
    const neighbour = catalogue.products.find((q) => q.category === p.category && q.id !== p.id);
    const pages = [`/p/${p.id}`, `/c/${p.category}`, '/', `/p/${neighbour.id}`];
    // as a guest: a signed-in customer's request never writes the cache (bots.conf, no-store)
    const look = async (target) => {
      const { res } = await edgeRequest({ target, cookie: false });
      return { res, d: describe(res) };
    };
    for (const target of pages) await look(target);
    const change = await edgeRequest({ method: 'POST', target: '/admin/price', form: new URLSearchParams({ id: String(p.id), price }).toString(), cookie: false });
    const after = [];
    for (const target of pages) {
      const { res, d } = await look(target);
      after.push({
        path: target,
        status: d.status,
        trace: d.trace.map(({ position, kind, source, url, ms }) => ({ position, kind, source, url, ms })),
        showsPrice: (res.body || '').includes(`$${Number(price).toFixed(2)}`),
        hasProduct: target === `/p/${p.id}` || (res.body || '').includes(`href="/p/${p.id}"`),
      });
    }
    return {
      product: { id: p.id, name: p.name, category: p.category, listPrice: p.price },
      price: Number(price).toFixed(2),
      change: { status: change.res.status, answer: json(change.res) || change.res.body },
      pages: after,
    };
  },
};

// Actors: start and stop (chapters 11-18, 23)
async function actorRoute(name, b) {
  if (!RUNNABLE.includes(name)) return [404, { error: `no actor '${name}'` }];
  if (!b.running) {
    await stopActor(name);
    stateCache = null;
    return { name, running: false, last: last.get(name) || null };
  }
  const via = b.via === 'direct' ? 'direct' : 'cdn';
  if (name === 'sale') {
    // the sale is every actor at once: the ones running on their own stop first
    await Promise.all(ACTORS.map(stopActor));
    startActor('sale', { via, sale: CATEGORIES.includes(b.sale) ? b.sale : 'camping' });
  } else {
    if (runs.has('sale')) return [409, { error: 'the flash sale is running every actor: stop it first' }];
    startActor(name, { via });
  }
  stateCache = null;
  return { name, running: true };
}

// ---- the server ------------------------------------------------------------------------------------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 65536) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://lab');
  try {
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (url.pathname.startsWith('/api/')) {
      const b = req.method === 'POST' ? await readBody(req) : {};
      if (b === null) return send(res, 400, { error: 'a JSON body' });
      const actor = /^\/api\/actors\/([\w-]+)$/.exec(url.pathname);
      const handler = actor && req.method === 'POST' ? (body) => actorRoute(actor[1], body) : api[`${req.method} ${url.pathname}`];
      if (!handler) return send(res, 404, { error: 'not found' });
      const out = await handler(b);
      return Array.isArray(out) ? send(res, out[0], out[1]) : send(res, 200, out);
    }
    if (req.method !== 'GET') return send(res, 404, { error: 'not found' });
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!/^[\w-]+\.(html|js|css|svg)$/.test(file)) return send(res, 404, 'not found', 'text/plain');
    fs.readFile(path.join(PUBLIC, file), (err, data) => {
      if (err) return send(res, 404, 'not found', 'text/plain');
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

server.listen(PORT, () => {
  console.log(`Edge Supply lab on :${PORT}: edge ${EDGE.origin}, origin ${ORIGIN.origin}, actors from ${ACTORS_SCRIPT}`);
});

// `docker compose stop` sends SIGTERM: end every actor's run the way its Stop button does, so a sale
// puts its prices back before the container goes.
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    server.close();
    await Promise.race([Promise.all([...runs.keys()].map(stopActor)), new Promise((r) => setTimeout(r, 8000))]);
    process.exit(0);
  });
}
