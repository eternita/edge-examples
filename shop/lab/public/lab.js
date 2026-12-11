// Edge Supply lab - the page. Every button calls the lab's /api/*, which makes the request a chapter makes
// (server.js); this file draws the answers and polls /api/state once a second for the numbers.
'use strict';

const $ = (sel) => document.querySelector(sel);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) e.append(kid instanceof Node ? kid : String(kid));
  return e;
};
const fmt = (n, digits = 0) => (n === null || n === undefined || Number.isNaN(n) ? '–' : Number(n).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits }));

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status}`);
  return data;
}

// ---- chapter links ---------------------------------------------------------------------------------
const TUTORIAL = 'https://github.com/eternita/edge-examples/blob/main/shop/tutorial/';
const CHAPTERS = {
  1: '01-origin-decides', 2: '02-personalised-page', 3: '03-bots', 4: '04-visitor-types', 5: '05-invalidation',
  6: '06-soft-refresh', 9: '09-failures', 11: '11-exemptions-dry-run', 12: '12-account-gate', 13: '13-one-loud-client',
  14: '14-credential-stuffing', 15: '15-impostors', 16: '16-honeypot', 17: '17-admin-by-address', 18: '18-challenge',
  23: '23-flash-sale',
};
function chapterLinks(list) {
  const nums = String(list).split(',').map((s) => s.trim()).filter(Boolean);
  const out = [nums.length > 1 ? 'chapters ' : 'chapter '];
  nums.forEach((n, i) => {
    if (i) out.push(', ');
    out.push(CHAPTERS[n] ? el('a', { href: `${TUTORIAL}${CHAPTERS[n]}.md`, target: '_blank', rel: 'noopener' }, n) : n);
  });
  return out;
}
for (const span of document.querySelectorAll('[data-chapters]')) span.append(...chapterLinks(span.dataset.chapters));

// ---- a fragment's source, as a word ----------------------------------------------------------------
const PERSONAL = /^\/fragments\/(greeting|cart-badge|beacon)/;
function source(t) {
  if (t.outcome && t.outcome !== 'success') return ['failed', t.outcome];
  if (t.source === 'from-cache') return ['cached', 'from the cache'];
  if (PERSONAL.test(t.url || '')) return ['personal', 'personal, never cached'];
  return ['fresh', 'from the origin'];
}
const statusPill = (s) => el('span', { class: `pill s${s ? String(s)[0] : 5}` }, s || 'no answer');

// ---- Request (chapters 1-4, 12, 15) ------------------------------------------------------------------
const AS = { browser: 'a browser', googlebot: 'Googlebot', impostor: 'an impostor', script: 'a script' };
const history = [];
let shown = null;

$('#req-method').addEventListener('change', () => { $('#req-form-body').hidden = $('#req-method').value !== 'POST'; });

$('#req-form').addEventListener('submit', (e) => { e.preventDefault(); sendRequest(); });

for (const b of document.querySelectorAll('[data-try]')) {
  b.addEventListener('click', () => {
    const [line, form] = b.dataset.try.split('|');
    const [method, path] = line.split(' ');
    $('#req-method').value = method;
    $('#req-path').value = path;
    $('#req-form-body').value = form || '';
    $('#req-form-body').hidden = method !== 'POST';
    sendRequest();
  });
}

async function sendRequest() {
  const btn = $('#req-form button');
  btn.disabled = true;
  try {
    const r = await api('POST', '/api/request', {
      method: $('#req-method').value, path: $('#req-path').value.trim(), as: $('#req-as').value, form: $('#req-form-body').value,
    });
    history.unshift(r);
    history.length = Math.min(history.length, 30);
    syncSession(r.session);
    showRequest(r);
  } catch (err) {
    $('#req-result').replaceChildren(el('p', { class: 'note bad' }, err.message));
  } finally {
    btn.disabled = false;
  }
}

function summarise(r) {
  const page = r.trace.find((t) => t.position === '0');
  const frags = r.trace.filter((t) => t.position !== '0');
  const cached = frags.filter((t) => t.source === 'from-cache').length;
  const bits = [];
  if (page) bits.push(`page ${page.source === 'from-cache' ? 'from the cache' : 'from the origin'}`);
  if (frags.length) bits.push(`${cached} of ${frags.length} fragments cached`);
  return bits.join(', ');
}

function renderHistory() {
  const ol = $('#req-history');
  ol.replaceChildren(...history.map((r) => el('li', {
    'aria-current': r === shown ? 'true' : undefined,
    onclick: () => showRequest(r),
  }, statusPill(r.status), el('span', { class: 'path' }, `${r.request.method} ${r.request.path}`),
  el('span', { class: 'muted' }, `as ${AS[r.request.as]} · ${fmt(r.ms)} ms${summarise(r) ? ` · ${summarise(r)}` : ''}`))));
}

function showRequest(r) {
  shown = r;
  renderHistory();
  const out = [];
  const location = (r.headers.find(([n]) => n === 'location') || [])[1];
  out.push(el('div', { class: 'head' },
    statusPill(r.status),
    el('strong', { class: 'mono' }, `${r.request.method} ${r.request.path}`),
    el('span', { class: 'muted' }, `as ${AS[r.request.as]}${r.request.sent.Cookie ? ', signed in' : ''} · ${fmt(r.ms)} ms · ${fmt(r.bytes / 1024, 1)} kB`),
    location ? el('button', {
      type: 'button', class: 'chip',
      onclick: () => {
        $('#req-method').value = 'GET'; $('#req-form-body').hidden = true;
        $('#req-path').value = location.replace(/^https?:\/\/[^/]+/, '');
        sendRequest();
      },
    }, `follow → ${location.replace(/^https?:\/\/[^/]+/, '')}`) : null));
  if (r.error) out.push(el('p', { class: 'note bad' }, `No answer: ${r.error}`));

  if (r.trace.length) {
    out.push(el('h3', {}, "The edge's trace: the page, then each fragment"));
    out.push(el('div', { class: 'scroll' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, el('th', {}, '#'), el('th', {}, 'what'), el('th', {}, 'from'), el('th', { class: 'n' }, 'ms'),
        el('th', { class: 'n' }, 'bytes'), el('th', {}, 'url'), el('th', {}, 'visitor'))),
      el('tbody', {}, r.trace.map((t) => {
        const [cls, word] = source(t);
        return el('tr', { title: t.line },
          el('td', { class: 'mono' }, t.position), el('td', {}, t.kind),
          el('td', {}, el('span', { class: `src ${cls}` }, word)),
          el('td', { class: 'n' }, fmt(t.ms)), el('td', { class: 'n' }, fmt(t.bytes)),
          el('td', { class: 'url' }, t.url), el('td', {}, [t.client, ...t.extra.filter((x) => x !== 'default' && x !== t.client)].join(' · ')));
      })))));
  } else if (r.status) {
    out.push(el('p', { class: 'note' }, 'No trace: the edge answered this itself, before the cache and the origin - a guard rule, or a path it does not proxy.'));
  }

  const s = r.shows;
  if (s && (s.title || s.heading)) {
    const rows = [];
    const add = (k, v) => rows.push(el('dt', {}, k), el('dd', {}, v));
    if (s.heading) add('heading', s.heading);
    if (s.price) add('price', s.price);
    if (s.greeting) add('greeting', s.greeting);
    if (s.cart) add('cart badge', s.cart);
    add('sign-up promo', s.promo ? 'shown' : 'not shown');
    add('spec table and JSON-LD', s.specs ? 'shown (only bots get it)' : 'not shown');
    out.push(el('h3', {}, 'The page shows'), el('dl', {}, rows));
  } else if (r.body && r.status) {
    out.push(el('h3', {}, 'The answer'), el('pre', {}, r.body.slice(0, 2000)));
  }

  if (r.headers.length) {
    out.push(el('h3', {}, 'Headers'), el('dl', {}, r.headers.flatMap(([n, v]) => [el('dt', { class: 'mono' }, n), el('dd', { class: 'mono' }, v)])));
  }
  out.push(el('details', {}, el('summary', {}, 'what was sent'),
    el('pre', {}, [`${r.request.method} ${r.request.path}`, ...Object.entries(r.request.sent).map(([k, v]) => `${k}: ${v}`)].join('\n'))));
  if (r.body && (s.title || s.heading)) out.push(el('details', {}, el('summary', {}, 'the page, as HTML'), el('pre', {}, r.body)));
  $('#req-result').replaceChildren(...out);
}

// the lab's shopper: one session, signed in or out through the store's own forms
function syncSession(sess) {
  $('#signed-in').checked = !!sess;
  if (sess) $('#shopper').value = sess.name;
}
$('#signed-in').addEventListener('change', async (e) => {
  try {
    const r = await api('POST', '/api/session', { signedIn: e.target.checked, name: $('#shopper').value });
    syncSession(r.session);
  } catch (err) {
    e.target.checked = !e.target.checked;
  }
});

// ---- Invalidate (chapter 5) -------------------------------------------------------------------------
let catalogue = { categories: [], products: [] };
const markdown = (price) => (Math.round(Number(price) * 90) / 100).toFixed(2);

async function loadCatalogue() {
  catalogue = await api('GET', '/api/catalogue');
  const sel = $('#price-product');
  sel.replaceChildren(...catalogue.categories.map((c) => el('optgroup', { label: c.name },
    catalogue.products.filter((p) => p.category === c.slug).map((p) => el('option', { value: p.id }, `#${p.id} ${p.name} - list $${p.price}`)))));
  sel.addEventListener('change', () => { $('#price-value').value = markdown(product().price); });
  $('#price-value').value = markdown(product().price);
  $('#sale-cat').replaceChildren(...catalogue.categories.map((c) => el('option', { value: c.slug, selected: c.slug === 'camping' }, c.name)));
}
const product = () => catalogue.products.find((p) => p.id === Number($('#price-product').value));

$('#price-form').addEventListener('submit', (e) => { e.preventDefault(); changePrice($('#price-value').value); });
$('#price-back').addEventListener('click', () => changePrice(product().price));

async function changePrice(price) {
  const buttons = document.querySelectorAll('#price-form button');
  buttons.forEach((b) => { b.disabled = true; });
  $('#price-result').replaceChildren(el('p', { class: 'muted small' }, 'Warming the pages, changing the price, asking again…'));
  try {
    showPrice(await api('POST', '/api/price', { id: product().id, price }));
  } catch (err) {
    $('#price-result').replaceChildren(el('p', { class: 'note bad' }, err.message));
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

function showPrice(r) {
  const a = r.change.answer || {};
  const edges = Array.isArray(a.edges) ? a.edges.map((e) => `${String(e.url || 'the edge').replace(/^https?:\/\//, '')} ${e.ok ? 'dropped it' : 'FAILED'}`).join(', ') : '';
  const out = [el('div', { class: 'head' }, statusPill(r.change.status),
    el('strong', { class: 'mono' }, 'POST /admin/price'),
    el('span', {}, `#${r.product.id} ${r.product.name}: $${r.price}`),
    a.tag ? el('span', { class: 'muted' }, `invalidated tag ${a.tag}${edges ? ` · ${edges}` : ''}`) : null)];
  out.push(el('h3', {}, 'Then the pages that show it, and a neighbour that does not'));
  out.push(el('div', { class: 'scroll' }, el('table', { class: 'data' },
    el('thead', {}, el('tr', {}, el('th', {}, 'page'), el('th', {}, 'the page'), el('th', {}, 'its fragments'), el('th', {}, `shows $${r.price}`))),
    el('tbody', {}, r.pages.map((p) => {
      const page = p.trace.find((t) => t.position === '0');
      const frags = p.trace.filter((t) => t.position !== '0');
      const fresh = frags.filter((t) => source(t)[0] === 'fresh');
      const [pcls, pword] = page ? source(page) : ['failed', `${p.status}`];
      return el('tr', {},
        el('td', { class: 'url' }, p.path),
        el('td', {}, el('span', { class: `src ${pcls}` }, pword)),
        el('td', {}, fresh.length
          ? fresh.map((t) => el('div', { class: 'small' }, el('span', { class: 'src fresh' }, 'fresh'), ' ', el('span', { class: 'mono' }, t.url)))
          : el('span', { class: 'muted small' }, `${frags.filter((t) => t.source === 'from-cache').length} cached, none fresh`)),
        el('td', {}, p.hasProduct ? (p.showsPrice ? 'yes' : 'NO') : el('span', { class: 'muted' }, 'not on this page')));
    })))));
  out.push(el('p', { class: 'small muted' }, 'The greeting and the cart badge are personal (maxage 0): the origin renders them on every view, so they are left out above. The product card is one fragment wherever it appears, so the first page that asks for it renders it, and the next one finds it in the cache.'));
  $('#price-result').replaceChildren(...out);
}

// ---- Origin (chapters 6, 9) ---------------------------------------------------------------------------
for (const b of document.querySelectorAll('#chaos-modes button')) {
  b.addEventListener('click', async () => {
    try {
      const c = await api('POST', '/api/chaos', { mode: b.dataset.mode, ms: Number($('#chaos-ms').value), path: $('#chaos-path').value.trim() || '/' });
      showChaos(c);
    } catch (err) {
      $('#chaos-state').replaceChildren(el('span', { class: 'note bad' }, err.message));
    }
  });
}
const CHAOS_WORDS = {
  ok: 'answers normally',
  slow: (c) => `waits ${fmt(c.ms)} ms before answering`,
  error: 'answers every request with a 500',
  down: 'closes every connection without answering',
};
function showChaos(c) {
  if (!c || !c.mode) return;
  for (const b of document.querySelectorAll('#chaos-modes button')) b.setAttribute('aria-pressed', String(b.dataset.mode === c.mode));
  const w = CHAOS_WORDS[c.mode];
  $('#chaos-state').replaceChildren('The origin ', el('strong', {}, typeof w === 'function' ? w(c) : w),
    c.mode !== 'ok' && c.path && c.path !== '/' ? ` - only under ${c.path}` : '', '.');
}

// ---- Actors (chapters 11-18, 23) -------------------------------------------------------------------------
// As traffic/README.md lists them.
const ACTORS = [
  ['shoppers', '198.51.100.1-10', 'browse, search now and then, add to the cart, sign in', '12,13'],
  ['googlebot', '192.0.2.10', 'reads robots.txt, then crawls a page a second', '16'],
  ['scraper', '203.0.113.21', 'walks the catalogue fast, following every link', '11,16'],
  ['search-flood', '203.0.113.13', 'five searches a second', '13'],
  ['stuffer', '203.0.113.14', 'two sign-ins a second, a new name each, each after the last answer', '14, 23'],
  ['scanner', '203.0.113.15', 'asks by address, probes, tries /admin, reads robots.txt', '11,16,17'],
  ['impostor', '203.0.113.16', "a browser's User-Agent without a browser's headers", '15,18'],
];
const COLS = ['2xx', '3xx', '403', '404', '429', '5xx'];

function buildActors() {
  $('#actors-table').replaceChildren(
    el('thead', {}, el('tr', {}, el('th', {}, ''), el('th', {}, 'actor'), el('th', { class: 'n' }, 'requests'),
      COLS.map((c) => el('th', { class: 'n' }, c)), el('th', {}, ''))),
    el('tbody', {}, ACTORS.map(([name, address, what, chapters]) => el('tr', { id: `actor-${name}` },
      el('td', {}, el('button', { type: 'button', 'data-actor': name, onclick: () => toggleActor(name) }, 'Start')),
      el('td', {}, el('strong', {}, name), ' ', el('span', { class: 'mono small muted' }, address), el('div', { class: 'what' }, what)),
      el('td', { class: 'n', 'data-k': 'requests' }, '–'),
      COLS.map((c) => el('td', { class: 'n', 'data-k': c }, '–')),
      el('td', { class: 'small' }, chapterLinks(chapters).slice(1))))));
}

let actorState = {};
async function toggleActor(name) {
  const running = !(actorState[name] && actorState[name].running);
  const btn = name === 'sale' ? $('#sale-btn') : document.querySelector(`[data-actor="${name}"]`);
  btn.disabled = true;
  btn.textContent = running ? 'Starting…' : 'Stopping…';
  try {
    await api('POST', `/api/actors/${name}`, { running, via: $('#via').value, sale: $('#sale-cat').value });
    lastShownFor = null;
  } catch (err) {
    $('#sale-info').textContent = err.message;
  } finally {
    btn.disabled = false;
    await poll();
  }
}
$('#sale-btn').addEventListener('click', () => toggleActor('sale'));

let lastShownFor = null;
function showActors(actors) {
  actorState = actors;
  const sale = actors.sale || {};
  for (const [name] of ACTORS) {
    const a = actors[name] || {};
    const row = $(`#actor-${name}`);
    const on = a.running || (sale.running && a.inSale);
    row.classList.toggle('on', !!on);
    const btn = row.querySelector('button');
    if (!btn.disabled) btn.textContent = a.running ? 'Stop' : 'Start';
    btn.disabled = !!sale.running;
    const c = (on && a.counts) || null;
    const total = c ? Object.values(c).reduce((s, v) => s + v, 0) : null;
    row.querySelector('[data-k="requests"]').textContent = c ? fmt(total) : '–';
    for (const k of COLS) {
      const v = c ? (k === '5xx' ? c['5xx'] + c.failed : k === '429' ? c['429'] : c[k]) : null;
      row.querySelector(`[data-k="${k}"]`).textContent = c ? fmt(v) : '–';
    }
  }
  const sb = $('#sale-btn');
  if (!sb.disabled) sb.textContent = sale.running ? 'End the sale' : 'Start the sale';
  $('#sale-info').textContent = sale.running
    ? `every actor at once, 40 shoppers, ${sale.sale} 20% off${sale.fromCache !== undefined && sale.fromCache !== null ? ` - ${fmt(sale.fromCache * 100, 1)}% of the shoppers' pages from the cache` : ''}`
    : '';

  // the summaries k6 printed when each run ended: the most recent first
  const ended = Object.entries(actors).filter(([, a]) => a.last).sort(([, x], [, y]) => y.last.ended.localeCompare(x.last.ended));
  const key = ended.map(([n, a]) => n + a.last.ended).join();
  if (key !== lastShownFor) {
    lastShownFor = key;
    $('#actor-last').replaceChildren(...ended.map(([n, a], i) => el('details', { open: i === 0 && n !== undefined ? true : undefined },
      el('summary', {}, `${n === 'sale' ? 'the flash sale' : n}: the last run's summary, ${new Date(a.last.ended).toLocaleTimeString()}`),
      el('pre', {}, a.last.summary || `(no output; k6 exited with ${a.last.code})`))));
  }
}

// ---- Numbers (every chapter) -------------------------------------------------------------------------------
$('#empty-cache').addEventListener('click', () => api('POST', '/api/cache/empty').then(poll));
$('#zero-stats').addEventListener('click', () => api('POST', '/api/stats/reset').then(poll));

const WINDOW = 120; // seconds of history in the charts
const samples = [];  // { t, edge, origin, hits, misses, guard, requests }

const sum = (o) => Object.values(o || {}).reduce((s, v) => s + (typeof v === 'number' ? v : 0), 0);
const ANSWERED = ['rejected', 'redirected', 'challenged'];

function sample(s) {
  if (s.edge.error || s.origin.error) return;
  const guard = Object.values(s.edge.guard).reduce((acc, r) => acc + ANSWERED.reduce((x, k) => x + (r[k] || 0), 0), 0);
  samples.push({
    t: Date.parse(s.time), edge: sum(s.edge.visitors), origin: sum(s.origin.requests),
    hits: s.edge.cacheReads.hit || 0, misses: s.edge.cacheReads.miss || 0, guard, requests: s.origin.requests, since: s.origin.since,
  });
  while (samples.length > WINDOW + 1) samples.shift();
}

// a per-second rate between two samples; a counter that went back (zeroed, restarted) gives no value
function rate(a, b, k) {
  if (!a || !b) return null;
  const d = b[k] - a[k];
  const dt = (b.t - a.t) / 1000;
  return d < 0 || dt <= 0 ? null : d / dt;
}
function series(k) { return samples.slice(1).map((s, i) => ({ t: s.t, v: rate(samples[i], s, k) })); }
function hitRatio(span = 5) {
  return samples.map((s, i) => {
    const a = samples[Math.max(0, i - span)];
    if (a === s) return { t: s.t, v: null };
    const h = s.hits - a.hits, m = s.misses - a.misses;
    return { t: s.t, v: h < 0 || m < 0 || h + m === 0 ? null : (100 * h) / (h + m) };
  }).slice(1);
}
const recent = (k, span = 5) => rate(samples[Math.max(0, samples.length - 1 - span)], samples[samples.length - 1], k);

function showNumbers(s) {
  const o = s.origin, e = s.edge;
  $('#since').textContent = o.since ? `origin counters since ${new Date(o.since).toLocaleTimeString()}` : '';
  const ratio = hitRatio(10).filter((p) => p.v !== null).pop();
  const tiles = [
    [fmt(recent('edge'), 1), 'visitor requests/s at the edge'],
    [fmt(recent('origin'), 1), 'requests/s at the origin'],
    [ratio ? `${fmt(ratio.v)}%` : '–', 'cache reads from the cache (10 s)'],
    [o.error ? '–' : fmt(o.queries), '"database queries" at the origin'],
    [o.error ? '–' : fmt(o.beacons), 'beacons (async includes)'],
    [o.error ? '–' : `${fmt(o.combine.batches)} / ${fmt(o.combine.parts)}`, 'combined requests / cards in them'],
  ];
  $('#tiles').replaceChildren(...tiles.map(([v, l]) => el('div', { class: 'tile' }, el('div', { class: 'v' }, v), el('div', { class: 'l' }, l))));

  lineChart($('#chart-rps'), {
    title: 'Requests per second',
    series: [
      { name: 'visitors at the edge', short: 'edge', color: 'var(--series-1)', points: series('edge') },
      { name: 'at the origin (pages and fragments)', short: 'origin', color: 'var(--series-2)', points: series('origin') },
    ],
  });
  lineChart($('#chart-hit'), {
    title: 'Cache reads served from the cache, % (5 s)', max: 100, unit: '%',
    series: [{ name: 'from the cache', color: 'var(--series-1)', points: hitRatio(5) }],
  });
  lineChart($('#chart-guard'), {
    title: 'Requests a guard rule refused or redirected, per second',
    series: [{ name: 'answered by a rule', color: 'var(--series-1)', points: series('guard') }],
  });

  // the origin's counters, the number most chapters end on
  const prev = samples[Math.max(0, samples.length - 6)];
  const routes = Object.entries(o.requests || {}).sort(([, x], [, y]) => y - x);
  $('#routes').replaceChildren($('#routes caption'),
    el('thead', {}, el('tr', {}, el('th', {}, 'route'), el('th', { class: 'n' }, 'requests'), el('th', { class: 'n' }, 'per s'))),
    el('tbody', {}, routes.length ? routes.map(([route, n]) => {
      const before = prev && prev.since === o.since && prev.requests ? prev.requests[route] || 0 : null;
      const last = samples[samples.length - 1];
      const r = before === null || !last || last === prev ? null : (n - before) / ((last.t - prev.t) / 1000);
      return el('tr', {}, el('td', { class: 'url' }, route), el('td', { class: 'n' }, fmt(n)), el('td', { class: 'n' }, r === null ? '–' : fmt(r, 1)));
    }) : el('tr', { class: 'empty' }, el('td', { colspan: 3 }, o.error ? `the origin: ${o.error}` : 'nothing yet'))));

  const rules = e.error ? [] : Object.entries(e.guard).flatMap(([name, r]) => Object.entries(r).filter(([, v]) => v > 0).map(([res, v]) => [name, res, v]))
    .sort((x, y) => y[2] - x[2]);
  $('#rules').replaceChildren($('#rules caption'),
    el('thead', {}, el('tr', {}, el('th', {}, 'rule'), el('th', {}, 'answer'), el('th', { class: 'n' }, 'requests'))),
    el('tbody', {}, rules.length ? rules.map(([name, res, v]) => el('tr', {}, el('td', { class: 'mono' }, name), el('td', {}, res), el('td', { class: 'n' }, fmt(v))))
      : el('tr', { class: 'empty' }, el('td', { colspan: 3 }, e.error ? `the edge: ${e.error}` : 'none yet'))));

  const open = (e.breakers || []).filter((b) => b.state !== 'closed');
  $('#breakers').replaceChildren(e.error ? '' : open.length
    ? el('span', {}, el('span', { class: 'pill s5' }, 'open'), ` circuit breaker${open.length > 1 ? 's' : ''}: ${open.map((b) => `${b.name} (${b.state.replace('_', '-')})`).join(', ')} - the edge is not asking the origin`)
    : el('span', {}, el('span', { class: 'pill s2' }, 'closed'), ' every circuit breaker: the edge asks the origin for what it does not have'));
}

// ---- a small line chart: 2 px lines, a recessive grid, the last value at the line's end, and a crosshair
// with every series' value under the pointer.
const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};
function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
}

function lineChart(fig, spec) {
  if (!fig.querySelector('svg')) {
    fig.append(el('div', { class: 'title' }, el('span', { class: 'name' }), el('span', { class: 'legend' })));
    fig.append(svg('svg', { role: 'img' }));
    fig.querySelector('svg').addEventListener('pointermove', (ev) => { fig.hover = ev.clientX; drawTip(fig); });
    fig.querySelector('svg').addEventListener('pointerleave', () => { fig.hover = null; drawTip(fig); });
  }
  fig.spec = spec;
  fig.querySelector('.name').textContent = spec.title;
  const legend = fig.querySelector('.legend');
  legend.replaceChildren(...(spec.series.length > 1 ? spec.series.map((s) => el('span', {}, el('span', { class: 'key', style: `background:${s.color}` }), s.name)) : []));

  const root = fig.querySelector('svg');
  const W = Math.max(200, root.clientWidth || 400), H = 132;
  const pad = { l: 34, r: 74, t: 8, b: 18 };
  const now = Date.now();
  const x = (t) => pad.l + ((t - (now - WINDOW * 1000)) / (WINDOW * 1000)) * (W - pad.l - pad.r);
  const all = spec.series.flatMap((s) => s.points.map((p) => p.v)).filter((v) => v !== null);
  const max = spec.max || niceMax(Math.max(...all, 0) * 1.1);
  const y = (v) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  root.setAttribute('viewBox', `0 0 ${W} ${H}`);
  root.setAttribute('aria-label', `${spec.title}: ${spec.series.map((s) => { const l = s.points.filter((p) => p.v !== null).pop(); return `${s.name} ${l ? fmt(l.v, 1) : 'no data'}`; }).join(', ')}`);
  const kids = [];
  for (const f of [0, 0.5, 1]) {
    kids.push(svg('line', { class: 'gridline', x1: pad.l, x2: W - pad.r, y1: y(max * f), y2: y(max * f) }));
    const t = svg('text', { x: pad.l - 6, y: y(max * f) + 4, 'text-anchor': 'end' });
    t.textContent = `${fmt(max * f, max < 5 ? 1 : 0)}${spec.unit || ''}`;
    kids.push(t);
  }
  for (const [s, label] of [[WINDOW, `-${WINDOW / 60}m`], [WINDOW / 2, `-${WINDOW / 120}m`], [0, 'now']]) {
    const t = svg('text', { x: x(now - s * 1000), y: H - 3, 'text-anchor': s === WINDOW ? 'start' : s === 0 ? 'end' : 'middle' });
    t.textContent = label;
    kids.push(t);
  }
  const ends = [];
  for (const s of spec.series) {
    let d = '';
    let pen = false;
    for (const p of s.points) {
      if (p.v === null) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
      pen = true;
    }
    kids.push(svg('path', { class: 'line', d, stroke: s.color }));
    const lastP = s.points.filter((p) => p.v !== null).pop();
    if (lastP) ends.push({ y: y(lastP.v), text: `${fmt(lastP.v, lastP.v < 10 ? 1 : 0)}${spec.unit || ''}${spec.series.length > 1 ? ` ${s.short || s.name}` : ''}` });
  }
  // the values at the right-hand end, nudged apart so they never overlap
  ends.sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
  for (const e of ends) {
    const t = svg('text', { class: 'end', x: W - pad.r + 6, y: e.y + 4 });
    t.textContent = e.text;
    kids.push(t);
  }
  fig.geom = { x, y, pad, W, H, now };
  root.replaceChildren(...kids);
  drawTip(fig);
}

function drawTip(fig) {
  const tip = $('#tip');
  const root = fig.querySelector('svg');
  root.querySelectorAll('.cross, .dot').forEach((n) => n.remove());
  if (fig.hover === null || fig.hover === undefined || !fig.spec) {
    if (tip.owner === fig) tip.hidden = true;
    return;
  }
  const box = root.getBoundingClientRect();
  const { x, y, pad, W, H } = fig.geom;
  const px = ((fig.hover - box.left) / box.width) * W;
  const ts = fig.spec.series[0].points.map((p) => p.t);
  if (!ts.length) return;
  const t = ts.reduce((best, c) => (Math.abs(x(c) - px) < Math.abs(x(best) - px) ? c : best), ts[0]);
  const cx = x(t);
  if (cx < pad.l - 4 || cx > W - pad.r + 4) return;
  root.append(svg('line', { class: 'cross', x1: cx, x2: cx, y1: pad.t, y2: H - pad.b }));
  const rows = [];
  for (const s of fig.spec.series) {
    const p = s.points.find((q) => q.t === t);
    if (p && p.v !== null) root.append(svg('circle', { class: 'dot', cx, cy: y(p.v), r: 4, fill: s.color }));
    rows.push(el('div', { class: 'r' }, el('span', { class: 'key', style: `background:${s.color};width:12px;height:2px;display:inline-block` }),
      el('b', {}, p && p.v !== null ? `${fmt(p.v, 1)}${fig.spec.unit || ''}` : '–'), el('span', {}, s.name)));
  }
  tip.replaceChildren(el('div', { class: 't' }, new Date(t).toLocaleTimeString()), ...rows);
  tip.owner = fig;
  tip.hidden = false;
  const left = Math.min(window.innerWidth - tip.offsetWidth - 8, box.left + (cx / W) * box.width + 12);
  tip.style.left = `${left}px`;
  tip.style.top = `${box.top + 4}px`;
}

// ---- polling ---------------------------------------------------------------------------------------------
let polling = null;
async function poll() {
  if (polling) return polling;
  polling = (async () => {
    try {
      const s = await api('GET', '/api/state');
      sample(s);
      $('#conn').className = 'conn ok';
      $('#conn').textContent = s.edge.error ? `edge: ${s.edge.error}` : s.origin.error ? `origin: ${s.origin.error}` : 'live';
      if (s.edge.error || s.origin.error) $('#conn').className = 'conn bad';
      showNumbers(s);
      showChaos(s.origin.chaos);
      showActors(s.actors);
      if (!document.activeElement || document.activeElement.id !== 'shopper') syncSession(s.session);
    } catch (err) {
      $('#conn').className = 'conn bad';
      $('#conn').textContent = 'the lab is not answering';
    } finally {
      polling = null;
    }
  })();
  return polling;
}

buildActors();
loadCatalogue().catch(() => {});
poll();
setInterval(poll, 1000);
window.addEventListener('resize', () => { for (const f of document.querySelectorAll('.chart')) if (f.spec) lineChart(f, f.spec); });
