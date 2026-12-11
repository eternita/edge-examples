// Edge Supply - the traffic simulator. k6 playing the clients the guard chapters (11-18) are about:
// named actors that run one at a time or together, each from an address of its own.
//
//   docker compose --profile traffic run --rm traffic shoppers search-flood
//   DURATION=5m docker compose --profile traffic run --rm traffic all
//   docker compose --profile traffic run --rm traffic sale      # chapter 23: all of them, and a merchant
//
// THE ADDRESSES. The simulator stands for a CDN in front of the store: it reaches the edge from the
// cdn network of compose.yaml and writes each visitor's address in X-Forwarded-For, the way a CDN
// does. The edge believes that header only because front-cache.client-ip.trusted-proxies names the
// CDN's range. VIA=direct sends the same traffic over the compose network, where the edge believes
// no header, so every actor is one client: the simulator's own address (chapter 13).
//
// The visitors' addresses are documentation ranges (RFC 5737), so none of them is anybody's:
// 198.51.100.0/24 the shoppers, 192.0.2.0/24 the crawler, 203.0.113.0/24 the ones the rules are for.
//
// Environment (compose.yaml passes them through): ACTORS (set by run.sh from the arguments),
// VIA (cdn | direct), DURATION (1m), SHOPPERS (10; 40 for the sale), SALE (camping: the category the
// flash sale marks down), CHECK (set: assert each actor's expected outcome, and exit non-zero when one
// is off - what CI runs), LAB (set by the lab, ../lab, which runs one actor per process until its Stop
// button interrupts it: the summary then says how long it actually ran).
import http from 'k6/http';
import { check, sleep } from 'k6';
import { parseHTML } from 'k6/html';
import exec from 'k6/execution';
import { Counter, Rate } from 'k6/metrics';

const VIA = (__ENV.VIA || 'cdn').toLowerCase();
if (VIA !== 'cdn' && VIA !== 'direct') throw new Error(`VIA is cdn or direct, not '${VIA}'`);
const BASE = VIA === 'direct' ? 'http://edge-direct:9080' : 'http://edge-cdn:9080';
// The edge's own address on the cdn network: what a scanner asks for instead of the store's name.
const EDGE_ADDRESS = '10.250.80.2:9080';
const DURATION = __ENV.DURATION || '1m';
const CHECK = !!__ENV.CHECK;
const LAB = !!__ENV.LAB;

const CATEGORIES = ['tools', 'camping', 'lighting', 'workwear'];

// The flash sale (chapter 23): `sale` instead of actor names runs every actor at once, plus the merchant,
// who marks one category down at the start and puts the prices back at the end, and the shoppers crowd
// that category. There are more of them, too.
const requested = (__ENV.ACTORS || 'all').split(/[\s,]+/).filter(Boolean);
const SALE_ON = requested.includes('sale');
const SALE = (__ENV.SALE || 'camping').toLowerCase();
if (!CATEGORIES.includes(SALE)) throw new Error(`SALE is a category - ${CATEGORIES.join(', ')} - not '${SALE}'`);
const SHOPPERS = Math.max(1, Math.min(250, Number(__ENV.SHOPPERS || (SALE_ON ? 40 : 10))));
// The catalogue (compose.yaml mounts data/), for the merchant: which products are in the sale, and their
// list prices, so a sale price is always 20% off the list price however many sales ran before it.
const SALE_ITEMS = SALE_ON
  ? JSON.parse(open('/data/products.json')).products.filter((p) => p.category === SALE)
    .map((p) => ({ id: p.id, list: p.price, sale: (Math.round(Number(p.price) * 80) / 100).toFixed(2) }))
  : [];
const WORDS = ['ridge', 'summit', 'light', 'bag', 'camp', 'hammer', 'wrench', 'saw', 'knife', 'tent', 'stove', 'filter', 'pole', 'work'];

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
// What a browser sends on a navigation, and a library does not bother with (chapter 15).
const BROWSER = {
  'User-Agent': CHROME,
  Accept: ACCEPT_HTML,
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Site': 'same-origin',
};

// ---- the actors ---------------------------------------------------------------------------------
// address: the X-Forwarded-For each one writes; what: one line for the summary; chapter: where the
// guard meets it; scenario: how much of it there is.
const ACTORS = {
  shoppers: {
    address: `198.51.100.1-${SHOPPERS}`,
    what: 'browse, search now and then, add to the cart, sign in',
    chapter: '12, 13',
    scenario: { executor: 'constant-vus', vus: SHOPPERS, duration: DURATION },
  },
  googlebot: {
    address: '192.0.2.10',
    what: 'reads robots.txt, then crawls a page a second',
    chapter: '16',
    scenario: { executor: 'constant-vus', vus: 1, duration: DURATION },
  },
  scraper: {
    address: '203.0.113.21',
    what: 'walks the catalogue fast, following every link',
    chapter: '11, 16',
    scenario: { executor: 'constant-vus', vus: 1, duration: DURATION },
  },
  'search-flood': {
    address: '203.0.113.13',
    what: 'five searches a second',
    chapter: '13',
    scenario: { executor: 'constant-arrival-rate', rate: 5, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 10, maxVUs: 20 },
  },
  // One VU: like most scripts it waits for each answer, so login-flood's held refusal paces it (chapter 23).
  stuffer: {
    address: '203.0.113.14',
    what: 'two sign-ins a second, a new name each, each after the last answer',
    chapter: '14, 23',
    scenario: { executor: 'constant-vus', vus: 1, duration: DURATION },
  },
  scanner: {
    address: '203.0.113.15',
    what: 'asks by address, probes, tries /admin, reads robots.txt for the paths it forbids',
    chapter: '11, 16, 17',
    scenario: { executor: 'constant-vus', vus: 1, duration: DURATION },
  },
  impostor: {
    address: '203.0.113.16',
    what: "a browser's User-Agent without a browser's headers, two pages a second",
    chapter: '15, 18',
    scenario: { executor: 'constant-arrival-rate', rate: 2, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 4, maxVUs: 10 },
  },
  // Only in the sale: an address in conf/admins.txt (the office), so /admin/ lets it through (chapter 17).
  merchant: {
    address: '192.168.10.5',
    what: `marks ${SALE} down 20% when the sale opens (one price change, one invalidation, per product), and back at the end`,
    chapter: '5, 17, 23',
    scenario: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: DURATION },
  },
};
const CROWD = Object.keys(ACTORS).filter((a) => a !== 'merchant');

const selected = SALE_ON ? Object.keys(ACTORS) : requested.includes('all') ? CROWD : requested;
for (const a of selected) {
  if (!ACTORS[a] || (a === 'merchant' && !SALE_ON)) {
    throw new Error(`no actor '${a}': choose from ${CROWD.join(', ')}, or all, or sale`);
  }
}

// ---- what each actor got back: one counter per actor and class, for the summary table -----------
// 4xx is any other 4xx; failed is no answer at all.
const CLASSES = ['2xx', '3xx', '403', '404', '429', '4xx', '5xx', 'failed'];
const metricName = (actor, cls) => `${actor.replace(/-/g, '_')}_${cls}`;
const counters = {};
for (const a of Object.keys(ACTORS)) {
  counters[a] = {};
  for (const c of CLASSES) counters[a][c] = new Counter(metricName(a, c));
}
// The share of an actor's requests a guard rule refused (429): what CHECK asserts for the loud ones.
const refused = new Rate('refused');

function classOf(status) {
  if (status === 0) return 'failed';
  if (status >= 500) return '5xx';
  if (status === 403 || status === 404 || status === 429) return String(status);
  if (status >= 400) return '4xx';
  if (status >= 300) return '3xx';
  return '2xx';
}

function record(actor, res) {
  counters[actor][classOf(res.status)].add(1);
  return res;
}

// ---- k6 options: one scenario per selected actor ------------------------------------------------
const scenarios = {};
const thresholds = {};
for (const a of selected) {
  scenarios[a] = { ...ACTORS[a].scenario, exec: a.replace(/-/g, '_'), gracefulStop: '5s' };
  if (CHECK) thresholds[`checks{scenario:${a}}`] = ['rate>0.99'];
}
if (CHECK) {
  // Each loud actor is mostly refused. The rest of its requests (the first of each window) pass.
  if (selected.includes('search-flood')) thresholds['refused{scenario:search-flood}'] = ['rate>0.5'];
  // The stuffer waits for each answer and each refusal is held 3s, so it sends ten a window and then
  // one guess per hold: fewer requests, and fewer of them refused, than a client that does not wait.
  if (selected.includes('stuffer')) thresholds['refused{scenario:stuffer}'] = ['rate>0.2'];
  if (selected.includes('impostor')) thresholds['refused{scenario:impostor}'] = ['rate>0.3'];
}
// The sale's number, printed whether CHECK is set or not: how many of the shoppers' pages the edge
// served without asking the origin for the page itself (trace line 0 says from-cache).
const fromCache = new Rate('from_cache');
if (SALE_ON && CHECK) thresholds['from_cache{scenario:shoppers}'] = ['rate>0.6'];

export const options = { scenarios, thresholds };

// ---- helpers ------------------------------------------------------------------------------------
const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];
const think = (min, max) => sleep(min + Math.random() * (max - min));

function withAddress(address, headers) {
  return { ...headers, 'X-Forwarded-For': address };
}

// Every same-site link on a page, as a path.
function links(res) {
  if (!res.body || typeof res.body !== 'string') return [];
  const out = [];
  parseHTML(res.body).find('a[href]').each((i, el) => {
    const href = el.getAttribute('href');
    if (href && href.startsWith('/') && !href.startsWith('//')) out.push(href.split('#')[0]);
  });
  return out;
}

// A request that follows redirects as a browser does, but to the path only. The edge writes its
// public port (front-cache.http-port, 8080) into a Location, and the simulator talks to it on 9080,
// as the CDN in front of it would. Each answer on the way is a request, and counted as one.
const label = (path) => path.replace(/\?.*/, '').replace(/\d+/g, '{n}');

function visit(actor, method, path, params, body) {
  let res;
  for (let hop = 0; hop < 5; hop++) {
    const p = { ...params, redirects: 0, tags: { name: label(path) } };
    res = record(actor, method === 'POST' ? http.post(`${BASE}${path}`, body, p) : http.get(`${BASE}${path}`, p));
    const location = res.headers.Location;
    if (res.status < 300 || res.status >= 400 || !location) return res;
    path = location.replace(/^https?:\/\/[^/]+/, '');
    method = 'GET'; // the store's redirects are 301, 302 and 303
  }
  return res;
}

// ---- shoppers: people, each from an address of their own -----------------------------------------
export function shoppers() {
  const address = `198.51.100.${((exec.vu.idInTest - 1) % 250) + 1}`;
  const headers = withAddress(address, BROWSER);
  const served = (res) => check(res, { 'a shopper is served': (r) => r.status === 200 });
  const get = (path) => {
    const res = visit('shoppers', 'GET', path, { headers });
    served(res);
    // the pages a cache can serve: home, categories, products (search, the cart and sign-in never are)
    const trace = res.headers['X-Frontcache-Trace-Request.0'];
    if (SALE_ON && res.status === 200 && trace && /^\/(c\/|p\/|$)/.test(path)) fromCache.add(trace.includes(' from-cache '));
    return res;
  };

  get('/');
  think(1, 3);
  const category = get(`/c/${SALE_ON && Math.random() < 0.8 ? SALE : pick(CATEGORIES)}`);
  think(1, 3);
  const products = links(category).filter((p) => /^\/p\/\d+$/.test(p));
  const product = products.length ? pick(products) : `/p/${1 + Math.floor(Math.random() * 96)}`;
  get(product);
  think(1, 3);

  if (Math.random() < 0.3) {
    get(`/search?q=${pick(WORDS)}`);
    think(1, 3);
  }
  if (Math.random() < 0.2) {
    served(visit('shoppers', 'POST', '/cart/add', { headers }, { id: product.slice(3), return: '/cart' }));
    think(1, 3);
  }
  if (Math.random() < 0.1) {
    get('/account'); // signed out: the edge sends them to /login (chapter 12)
    think(1, 3);
  }
  if (Math.random() < 0.05) {
    served(visit('shoppers', 'POST', '/login', { headers }, { name: `Shopper ${exec.vu.idInTest}`, return: '/account' }));
    think(1, 3);
  }
}

// ---- googlebot: a polite crawler -----------------------------------------------------------------
const GOOGLEBOT = {
  'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  Accept: ACCEPT_HTML,
};
let crawl = null; // per VU: what robots.txt forbids, and the pages still to visit

export function googlebot() {
  const headers = withAddress(ACTORS.googlebot.address, GOOGLEBOT);
  if (!crawl || crawl.queue.length === 0) {
    const robots = record('googlebot', http.get(`${BASE}/robots.txt`, { headers }));
    const disallow = String(robots.body || '').split('\n')
      .filter((l) => /^disallow:/i.test(l)).map((l) => l.slice(9).trim()).filter(Boolean);
    crawl = { disallow, queue: ['/'], seen: new Set(['/']) };
  }
  const path = crawl.queue.shift();
  const res = visit('googlebot', 'GET', path, { headers });
  check(res, {
    'googlebot is served': (r) => r.status === 200,
    'googlebot keeps out of what robots.txt forbids': () => !crawl.disallow.some((d) => path.startsWith(d)),
  });
  for (const link of links(res)) {
    if (crawl.seen.has(link) || crawl.disallow.some((d) => link.startsWith(d))) continue;
    crawl.seen.add(link);
    crawl.queue.push(link);
  }
  sleep(1);
}

// ---- scraper: the catalogue as fast as it goes, every link followed, hidden or not ----------------
const SCRAPER = { 'User-Agent': 'python-requests/2.32.3', Accept: '*/*' };
let walk = null;

export function scraper() {
  const headers = withAddress(ACTORS.scraper.address, SCRAPER);
  if (!walk || walk.queue.length === 0) walk = { queue: ['/'], seen: new Set(['/']) };
  const path = walk.queue.shift();
  const res = visit('scraper', 'GET', path, { headers });
  if (path.startsWith('/no-crawl/')) {
    check(res, { 'the scraper falls into the honeypot': (r) => r.status === 404 });
  } else {
    check(res, { 'the scraper is served': (r) => r.status === 200 });
  }
  for (const link of links(res)) {
    if (walk.seen.has(link)) continue;
    walk.seen.add(link);
    walk.queue.push(link);
  }
  sleep(0.05);
}

// ---- search-flood: one loud client on the one path that is never cached --------------------------
export function search_flood() {
  const headers = withAddress(ACTORS['search-flood'].address, { 'User-Agent': 'Go-http-client/1.1' });
  const q = Math.random().toString(36).slice(2, 5);
  const res = record('search-flood', http.get(`${BASE}/search?q=${q}`, { headers, responseType: 'none', tags: { name: '/search' } }));
  check(res, { 'the search flood is answered or refused': (r) => r.status === 200 || r.status === 429 });
  refused.add(res.status === 429);
}

// ---- stuffer: credential stuffing on the sign-in form --------------------------------------------
export function stuffer() {
  const headers = withAddress(ACTORS.stuffer.address, { 'User-Agent': 'python-requests/2.32.3' });
  const name = `user${Math.floor(Math.random() * 1e6)}`;
  const res = record('stuffer', http.post(`${BASE}/login`, { name, password: 'hunter2', return: '/account' },
    { headers, redirects: 0, responseType: 'none', tags: { name: '/login' } }));
  check(res, {
    'the stuffer is signed in or refused': (r) => r.status === 303 || r.status === 429,
    'a refused sign-in is held 3s': (r) => r.status !== 429 || r.timings.duration >= 2900,
  });
  refused.add(res.status === 429);
  sleep(0.5);
}

// ---- scanner: what walks every site on the internet ----------------------------------------------
const SCANNER = { 'User-Agent': 'zgrab/0.x', Accept: '*/*' };

export function scanner() {
  const headers = withAddress(ACTORS.scanner.address, SCANNER);
  const probe = (method, path, expected, extra = {}) => {
    const params = { headers: { ...headers, ...extra }, redirects: 0, responseType: 'none', tags: { name: path } };
    const res = record('scanner', method === 'POST' ? http.post(`${BASE}${path}`, { id: '1' }, params) : http.get(`${BASE}${path}`, params));
    check(res, { [`the scanner gets ${expected} for ${method} ${path}`]: (r) => r.status === expected });
  };
  probe('GET', '/', 301, { Host: EDGE_ADDRESS }); // by address, not by name (chapter 11)
  probe('GET', '/wp-login.php', 404);
  probe('GET', '/.env', 404);
  probe('POST', '/admin/price', 403); // not from the office (chapter 17)
  probe('GET', '/robots.txt', 200);
  probe('GET', '/no-crawl/', 404); // what robots.txt forbids is what it wants (chapter 16)
  sleep(2);
}

// ---- impostor: a library that says it is Chrome --------------------------------------------------
// Everything a browser sends but the Sec-Fetch-* headers, which a library does not bother with.
const IMPOSTOR = { 'User-Agent': CHROME, Accept: ACCEPT_HTML, 'Accept-Language': 'en-US,en;q=0.9' };

export function impostor() {
  const headers = withAddress(ACTORS.impostor.address, IMPOSTOR);
  const path = Math.random() < 0.8 ? `/p/${1 + Math.floor(Math.random() * 96)}` : `/c/${pick(CATEGORIES)}`;
  const res = record('impostor', http.get(`${BASE}${path}`, { headers, responseType: 'none', tags: { name: label(path) } }));
  check(res, { 'the impostor is served or refused': (r) => r.status === 200 || r.status === 429 });
  refused.add(res.status === 429);
}

// ---- merchant: the flash sale opens --------------------------------------------------------------
// One price change per product of the sale category, through the edge like any request. /admin/price
// changes the price and asks every edge to invalidate product-<id>, so the product page, its card in
// every grid and its spec table are re-rendered once, on their next view, and nothing else is.
function markDown(price) {
  const headers = withAddress(ACTORS.merchant.address, { 'User-Agent': 'edge-supply-backoffice/1.0' });
  for (const item of SALE_ITEMS) {
    const res = record('merchant', http.post(`${BASE}/admin/price`, { id: String(item.id), price: price(item) },
      { headers, redirects: 0, tags: { name: '/admin/price' } }));
    check(res, {
      'the merchant changes a price': (r) => r.status === 200,
      'every edge drops the old one': (r) => r.status === 200 && r.json('edges').every((e) => e.ok),
    });
  }
}

export function merchant() {
  markDown((item) => item.sale);
}

// The sale ends with the run: the list prices come back, the same way.
export function teardown() {
  if (SALE_ON) markDown((item) => item.list);
}

// ---- the summary: what each actor got back -------------------------------------------------------
export function handleSummary(data) {
  const count = (a, c) => {
    const m = data.metrics[metricName(a, c)];
    return m ? m.values.count : 0;
  };
  const pad = (s, n) => String(s).padEnd(n);
  const num = (s, n) => String(s).padStart(n);
  const lines = [];
  const ran = LAB ? `${Math.round(data.state.testRunDurationMs / 1000)}s` : DURATION;
  lines.push('');
  lines.push(VIA === 'direct'
    ? `Edge Supply traffic, ${ran} over the compose network (VIA=direct): the edge believed no X-Forwarded-For,`
      + '\nso every actor below was one client to it - the simulator\'s own address.'
    : `Edge Supply traffic, ${ran} through the CDN: the edge believed each actor's own address.`);
  lines.push('');
  lines.push(`${pad('actor', 14)}${pad('address', 22)}${num('requests', 9)}${CLASSES.map((c) => num(c, 7)).join('')}  chapter`);
  for (const a of selected) {
    const total = CLASSES.reduce((s, c) => s + count(a, c), 0);
    lines.push(`${pad(a, 14)}${pad(ACTORS[a].address, 22)}${num(total, 9)}${CLASSES.map((c) => num(count(a, c), 7)).join('')}  ${ACTORS[a].chapter}`);
  }
  lines.push('');
  for (const a of selected) lines.push(`  ${pad(a, 14)}${ACTORS[a].what}`);
  if (SALE_ON && data.metrics.from_cache) {
    const m = data.metrics.from_cache.values;
    lines.push('');
    lines.push(`The sale on ${SALE}: ${m.passes} of the shoppers' ${m.passes + m.fails} pages came from the edge's cache`
      + ` (${(m.rate * 100).toFixed(1)}%); the rest were rendered by the origin.`);
  }

  if (CHECK) {
    lines.push('');
    let ok = true;
    for (const [name, m] of Object.entries(data.metrics).sort(([x], [y]) => x.localeCompare(y))) {
      for (const [expr, t] of Object.entries(m.thresholds || {})) {
        ok = ok && t.ok;
        lines.push(`  ${t.ok ? 'ok  ' : 'FAIL'}  ${name} ${expr}  (${(m.values.rate * 100).toFixed(1)}%)`);
      }
    }
    for (const g of [data.root_group, ...(data.root_group.groups || [])]) {
      for (const c of g.checks || []) {
        if (c.fails > 0) lines.push(`        ${c.fails} of ${c.passes + c.fails} failed: ${c.name}`);
      }
    }
    lines.push(ok ? '  every actor got what its chapter says' : '  an actor did not get what its chapter says');
  }
  lines.push('');
  return { stdout: lines.join('\n') };
}
