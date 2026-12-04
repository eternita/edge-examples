<?php
// Edge Supply - the PHP origin: plain PHP 8.4 under Apache (mod_php, prefork), no framework.
//
// The same store as ../node/server.js, the reference implementation of ../../SPEC.md: routing, the
// session and cart, and the response headers that tell Frontcache what to cache. The markup is in
// ../../templates and the catalogue in ../../data, shared with every other origin language, so this
// file holds only what is per language. Apache sends every path here (apache.conf), so this one file
// is the application. Section numbers (§) are SPEC.md's.
//
// One thing differs in kind from the other languages: PHP is shared-nothing. Every request starts
// with empty memory, and under prefork each runs in a process of its own, so no PHP variable can hold
// the sessions, carts, prices, counters and chaos switch that SPEC wants shared by every request.
// They live in APCu, a key-value store in shared memory that every Apache child maps (see "shared
// state" below). That is the usual PHP answer: a store outside the request.
declare(strict_types=1);

require __DIR__ . '/vendor/autoload.php';

// ---- configuration (§2) ---------------------------------------------------------------------
define('ROOT', realpath(getenv('SHOP_ROOT') ?: __DIR__ . '/../..'));
define('DELAY_MS', (int) (getenv('ORIGIN_DELAY_MS') === false ? 150 : getenv('ORIGIN_DELAY_MS')));
define('SEARCH_DELAY_MS', 800);
define('EDGE_URLS', array_values(array_filter(array_map('trim', explode(',', getenv('EDGE_URLS') ?: 'http://edge:9080')))));
define('FC_API_KEY', getenv('FC_API_KEY') ?: 'CHANGE_ME');
define('COMBINE', strtolower(getenv('COMBINE') ?: 'on') !== 'off');
define('LANG', 'php');
define('SESSION_COOKIE', 'shop_session');

// ---- shared state: APCu ---------------------------------------------------------------------
// A counter is one apcu_inc, which is atomic in shared memory. A value that is read, changed and
// written back (a session's cart, the list of counted routes) is changed under a lock, or two
// requests reading it at once would each write back their own copy and one change would be lost.
// The lock is apcu_add, which only one process can win, with a 5 s TTL so a process that dies
// holding it cannot wedge the rest. Nothing ever sleeps while holding it.
function locked(string $name, callable $fn): mixed
{
    while (!apcu_add("lock:$name", getmypid(), 5)) usleep(100);
    try { return $fn(); } finally { apcu_delete("lock:$name"); }
}

// ---- templates and data (§3) ----------------------------------------------------------------
// "Load the file at startup and keep the products in memory": PHP has no startup, so the first
// request parses data/products.json into APCu and every later one reads it from there. A price set
// by /admin/price is kept beside it as price:<id>, until the container restarts.
function catalogue(): array
{
    static $c;
    return $c ??= apcu_entry('catalogue', function () {
        $data = json_decode(file_get_contents(ROOT . '/data/products.json'), true, 512, JSON_THROW_ON_ERROR);
        $products = [];
        foreach ($data['products'] as $p) $products[$p['id']] = $p; // keyed by id, still in file order
        return ['categories' => $data['categories'], 'products' => $products];
    });
}

function product(?int $id): ?array
{
    $p = catalogue()['products'][$id] ?? null;
    if ($p !== null && ($price = apcu_fetch("price:$id")) !== false) $p['price'] = $price;
    return $p;
}

function categoryName(string $slug): ?string
{
    foreach (catalogue()['categories'] as $c) if ($c['slug'] === $slug) return $c['name'];
    return null;
}

function render(string $template, array $view): string
{
    static $mustache;
    $mustache ??= new Mustache\Engine([
        'loader' => new Mustache\Loader\FilesystemLoader(ROOT . '/templates'),
        'partials_loader' => new Mustache\Loader\FilesystemLoader(ROOT . '/templates/partials'),
        'cache' => sys_get_temp_dir() . '/mustache', // templates compiled to PHP once, then opcached
        // mustache.php escapes with htmlspecialchars (& < > "); mustache.js, which every other origin's
        // HTML is compared with, also escapes ' / ` and =. The same eight, so the bytes are the same.
        'escape' => fn($v) => strtr((string) $v, ['&' => '&amp;', '<' => '&lt;', '>' => '&gt;', '"' => '&quot;',
            "'" => '&#39;', '/' => '&#x2F;', '`' => '&#x60;', '=' => '&#x3D;']),
        // what mustache.js does not have either
        'lambdas' => false, 'dynamic_names' => false, 'inheritance' => false,
    ]);
    return $mustache->render($template, $view);
}

// ---- instrumentation (§6) -------------------------------------------------------------------
// The counters of one "epoch" are keys stats:<gen>:*. A reset starts a new epoch rather than
// zeroing keys one by one, so a reader never sees half a reset.
function epoch(): array
{
    return apcu_entry('stats:epoch', fn() => ['gen' => 1, 'since' => now('Y-m-d\TH:i:s.v\Z')]);
}

function bump(string $counter, int $by = 1): void
{
    apcu_inc('stats:' . epoch()['gen'] . ":$counter", $by);
}

function countRequest(string $key): void
{
    $g = epoch()['gen'];
    if (apcu_add("stats:$g:req:$key", 1)) { // the first of its kind: keep the order keys appeared in
        locked("stats:$g:keys", fn() => apcu_store("stats:$g:keys", [...(apcu_fetch("stats:$g:keys") ?: []), $key]));
    } else {
        apcu_inc("stats:$g:req:$key");
    }
}

function resetStats(): void
{
    locked('stats:reset', function () {
        $old = epoch()['gen'];
        apcu_store('stats:epoch', ['gen' => $old + 1, 'since' => now('Y-m-d\TH:i:s.v\Z')]);
        apcu_delete(new APCUIterator("/^stats:$old:/", APC_ITER_KEY));
    });
}

function stats(): array
{
    ['gen' => $g, 'since' => $since] = epoch();
    $n = fn(string $k) => (int) apcu_fetch("stats:$g:$k");
    $requests = [];
    foreach (apcu_fetch("stats:$g:keys") ?: [] as $k) $requests[$k] = $n("req:$k");
    return ['lang' => LANG, 'since' => $since, 'requests' => (object) $requests, 'queries' => $n('queries'),
        'combine' => ['batches' => $n('batches'), 'parts' => $n('parts')], 'beacons' => $n('beacons'), 'chaos' => chaos()];
}

function chaos(): array
{
    return apcu_fetch('chaos') ?: ['mode' => 'ok', 'ms' => 0, 'path' => '/'];
}

// One "database query": what makes an origin render cost something on a laptop. Every route that
// reads the catalogue calls it exactly once, whatever the number of products it reads (§6.1).
function query(array $ids): array
{
    bump('queries');
    if (DELAY_MS > 0) sleepMs(DELAY_MS);
    return array_values(array_filter(array_map('product', $ids)));
}

// ---- helpers --------------------------------------------------------------------------------
function now(string $format): string
{
    return (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format($format);
}

function rendered(): string { return now('H:i:s.v') . ' by ' . LANG; }
function sleepMs(int|float $ms): void { usleep((int) ($ms * 1000)); } // only this process waits

// Money in cents, from the decimal string (no float on the way): "19.5" is 1950.
function cents(string $price): int
{
    [$whole, $fraction] = explode('.', "$price.");
    return (int) $whole * 100 + (int) str_pad(substr($fraction, 0, 2), 2, '0');
}
function money(int $c): string { return sprintf('%d.%02d', intdiv($c, 100), $c % 100); }

// A product id from a query, a form or JSON: an integer, or null (and then no product).
function intId(mixed $v): ?int
{
    return is_int($v) ? $v : (is_string($v) && ($i = filter_var($v, FILTER_VALIDATE_INT)) !== false ? $i : null);
}

function initials(string $name): string
{
    return strtoupper(substr(implode('', array_map(fn($w) => $w[0] ?? '', preg_split('/\s+/', $name))), 0, 2));
}

function productView(array $p): array
{
    return ['id' => $p['id'], 'name' => $p['name'], 'price' => $p['price'], 'color' => $p['color'],
        'initials' => initials($p['name']), 'category' => $p['category']];
}

// A relative path on this site, or the fallback - never a redirect to somewhere else.
function safeReturn(mixed $v, string $fallback): string
{
    return is_string($v) && preg_match('#^/(?![/\\\\])#', $v) && !preg_match('/[\r\n]/', $v) ? $v : $fallback;
}

// The body as an array, from a form or from JSON (/admin/price and /origin/chaos take either).
function body(): array
{
    if (str_starts_with($_SERVER['CONTENT_TYPE'] ?? '', 'application/json')) {
        $json = json_decode(file_get_contents('php://input'), true);
        return is_array($json) ? $json : [];
    }
    return $_POST;
}

function str(array $from, string $key): string { return is_string($v = $from[$key] ?? '') ? $v : ''; }

// ---- the response ---------------------------------------------------------------------------
// The cache contract (§4): what the edge may do with this response.
function fc(string $maxage, ?string $tags = null, ?string $refresh = null): void
{
    header("x-frontcache-component-maxage: $maxage");
    if ($tags !== null) header("x-frontcache-component-tags: $tags");
    if ($refresh !== null) header("x-frontcache-component-refresh: $refresh");
}

function send(int $status, string $type, string $body): void
{
    http_response_code($status);
    header("Content-Type: $type");
    header('Content-Length: ' . strlen($body));
    echo $body; // Apache drops it for a HEAD
}

function text(int $status, string $body): void { send($status, 'text/plain; charset=utf-8', $body); }

function json(mixed $data, int $status = 200): void
{
    send($status, 'application/json; charset=utf-8', json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE));
}

function html(string $template, array $view, int $status = 200): void
{
    send($status, 'text/html; charset=utf-8', render($template, ['rendered' => rendered(), 'combine' => COMBINE, ...$view]));
}

function redirect(int $status, string $location): void // relative: the edge rewrites it onto its host
{
    http_response_code($status);
    header("Location: $location");
}

function notFound(): void
{
    fc('0');
    html('pages/not-found', ['title' => 'Not found', 'beaconPage' => 'not-found'], 404);
}

// ---- sessions (§5): in APCu, any name, no password ------------------------------------------
// Not PHP's own session_start(): SPEC wants the cookie as shop_session=<32 hex>; Path=/; HttpOnly;
// SameSite=Lax, and the session in the memory every request shares.
function sessionId(): ?string { return is_string($id = $_COOKIE[SESSION_COOKIE] ?? null) ? $id : null; }
function session(): ?array { return ($id = sessionId()) !== null ? (apcu_fetch("session:$id") ?: null) : null; }

function newSession(string $name): string
{
    $id = bin2hex(random_bytes(16));
    apcu_store("session:$id", ['name' => $name, 'cart' => [], 'orders' => []]);
    header('Set-Cookie: ' . SESSION_COOKIE . "=$id; Path=/; HttpOnly; SameSite=Lax", false);
    return $id;
}

function updateSession(string $id, callable $change): ?array // read-modify-write, under the lock
{
    return locked("session:$id", function () use ($id, $change) {
        $s = apcu_fetch("session:$id");
        if ($s === false) return null;
        apcu_store("session:$id", $s = $change($s));
        return $s;
    });
}

// ---- the routes -----------------------------------------------------------------------------
// route('GET', '/p/:id', ...): `:name` is one path segment, passed to the handler. A GET route
// answers HEAD too. A named route is counted (§6.1) and subject to chaos (§6.2); the
// instrumentation and the health check are neither.
$routes = [];
function route(string $method, string $pattern, ?string $name, callable $handler): void
{
    global $routes;
    $regex = '#^' . preg_replace('#\\\\:\w+#', '([^/]+)', preg_quote($pattern, '#')) . '$#';
    $routes[] = [$method, $regex, $name, $handler];
}

// -- pages
route('GET', '/', '/', function () {
    $featured = [];
    foreach (catalogue()['categories'] as $c) {
        $ids = array_keys(array_filter(catalogue()['products'], fn($p) => $p['category'] === $c['slug']));
        array_push($featured, ...array_slice($ids, 0, 2));
    }
    query($featured);
    fc('10m', 'home');
    html('pages/home', ['title' => 'Home', 'beaconPage' => 'home', 'featured' => array_map(fn($id) => ['id' => $id], $featured),
        'categories' => catalogue()['categories']]);
});

route('GET', '/c/:category', '/c/{category}', function (string $slug) {
    $name = categoryName($slug);
    if ($name === null) { notFound(); return; }
    $ids = array_keys(array_filter(catalogue()['products'], fn($p) => $p['category'] === $slug));
    query($ids);
    fc('bot:1d, guest:10m', "category-$slug");
    html('pages/category', ['title' => $name, 'name' => $name, 'count' => count($ids),
        'products' => array_map(fn($id) => ['id' => $id], $ids), 'beaconPage' => "category-$slug"]);
});

route('GET', '/p/:id', '/p/{id}', function (string $id) {
    $p = query([ctype_digit($id) && $id === (string) (int) $id ? (int) $id : null])[0] ?? null; // /p/05 is not /p/5
    if ($p === null) { notFound(); return; }
    fc('bot:30d, guest:1h', "product-{$p['id']}", 'soft');
    html('pages/product', ['title' => $p['name'], ...productView($p), 'categoryName' => categoryName($p['category']),
        'beaconPage' => "product-{$p['id']}"]);
});

route('GET', '/search', '/search', function () {
    $q = mb_substr(trim(str($_GET, 'q')), 0, 100);
    sleepMs(SEARCH_DELAY_MS);
    bump('queries');
    $results = $q === '' ? [] : array_slice(array_filter(catalogue()['products'], fn($p) => stripos($p['name'], $q) !== false), 0, 24);
    fc('0');
    html('pages/search', ['title' => 'Search', 'q' => $q, 'hasQuery' => $q !== '', 'count' => count($results),
        'results' => array_map(fn($p) => ['id' => $p['id']], array_values($results)), 'beaconPage' => 'search']);
});

// -- fragments
route('GET', '/fragments/header', '/fragments/header', function () {
    fc('1d', 'layout');
    html('fragments/header', ['categories' => catalogue()['categories']]);
});

route('GET', '/fragments/greeting', '/fragments/greeting', function () {
    $s = session();
    fc('0');
    html('fragments/greeting', ['signedIn' => $s !== null, 'name' => $s['name'] ?? null]);
});

route('GET', '/fragments/cart-badge', '/fragments/cart-badge', function () {
    $s = session();
    fc('0');
    html('fragments/cart-badge', ['count' => $s ? array_sum($s['cart']) : 0]);
});

route('GET', '/fragments/product-card', '/fragments/product-card', function () {
    if (isset($_GET['fc-combine'])) { combinedProductCards(); return; }
    $p = query([intId($_GET['id'] ?? null)])[0] ?? null;
    if ($p === null) { fc('0'); text(404, "no such product\n"); return; }
    fc('1h', "product-{$p['id']}");
    html('fragments/product-card', productView($p));
});

// Include combining (§7; include-combining.md §4-§5): N cards, one origin request, ONE query. A loop
// over the single-card handler would answer the same JSON and defeat the point.
function combinedProductCards(): void
{
    $n = filter_var($_GET['fc-parts'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 100]]);
    if ($_GET['fc-combine'] !== '1' || $n === false) { text(400, "bad combined request\n"); return; }
    $qs = [];
    for ($i = 0; $i < $n; $i++) {
        if (!is_string($q = $_GET["fc-part-$i"] ?? null)) { text(400, "missing fc-part-$i\n"); return; }
        $qs[] = $q;
    }
    $ids = array_map(function ($q) { parse_str($q, $member); return intId($member['id'] ?? null); }, $qs);
    $found = array_column(query($ids), null, 'id');
    bump('batches');
    bump('parts', $n);
    $stamp = rendered();
    $parts = array_map(function ($q, $id) use ($found, $stamp) {
        $p = $found[$id] ?? null;
        if ($p === null) return ['q' => $q, 'status' => 404, 'headers' => new stdClass(), 'body' => ''];
        return ['q' => $q, 'status' => 200, 'headers' => [
            'Content-Type' => ['text/html; charset=utf-8'],
            'x-frontcache-component-maxage' => ['1h'],
            'x-frontcache-component-tags' => ["product-{$p['id']}"],
        ], 'body' => render('fragments/product-card', ['rendered' => $stamp, ...productView($p)])];
    }, $qs, $ids);
    header('x-frontcache-combine: 1');
    json(['v' => 1, 'parts' => $parts]);
}

route('GET', '/fragments/stock', '/fragments/stock', function () {
    $p = query([intId($_GET['id'] ?? null)])[0] ?? null;
    if ($p === null) { fc('0'); text(404, "no such product\n"); return; }
    // soft: once the 10 s are up, the edge keeps serving the old line while ONE request refreshes it
    fc('10s', "stock-{$p['id']}", 'soft');
    $stock = $p['stock'];
    html('fragments/stock', ['stock' => $stock, 'out' => $stock === 0, 'low' => $stock > 0 && $stock <= 5, 'plenty' => $stock > 5]);
});

route('GET', '/fragments/specs', '/fragments/specs', function () {
    $p = query([intId($_GET['id'] ?? null)])[0] ?? null;
    if ($p === null) { fc('0'); text(404, "no such product\n"); return; }
    fc('30d', "product-{$p['id']}");
    html('fragments/specs', ['name' => $p['name'], 'price' => $p['price'], ...$p['specs']]);
});

route('GET', '/fragments/promo', '/fragments/promo', function () {
    fc('1d', 'promo');
    html('fragments/promo', []);
});

route('GET', '/fragments/beacon', '/fragments/beacon', function () {
    bump('beacons');
    fc('0');
    text(200, '');
});

// -- sign-in (§5)
route('GET', '/login', '/login', function () {
    fc('0');
    html('pages/login', ['title' => 'Sign in', 'returnTo' => safeReturn($_GET['return'] ?? null, '/account'), 'beaconPage' => 'login']);
});

route('POST', '/login', '/login', function () {
    $name = mb_substr(trim(str($_POST, 'name')), 0, 40);
    $returnTo = safeReturn($_POST['return'] ?? null, '/account');
    fc('0');
    if ($name === '') {
        html('pages/login', ['title' => 'Sign in', 'returnTo' => $returnTo, 'error' => 'Any name will do, but it cannot be empty.', 'beaconPage' => 'login'], 400);
        return;
    }
    newSession($name);
    redirect(303, $returnTo);
});

route('POST', '/logout', '/logout', function () {
    if (($id = sessionId()) !== null) apcu_delete("session:$id");
    fc('0');
    header('Set-Cookie: ' . SESSION_COOKIE . '=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT', false);
    redirect(303, '/');
});

route('GET', '/account', '/account', function () {
    $s = session();
    fc('0');
    if ($s === null) { redirect(302, '/login?return=' . rawurlencode('/account')); return; }
    html('pages/account', ['title' => 'Account', 'name' => $s['name'], 'hasOrders' => count($s['orders']) > 0,
        'orders' => $s['orders'], 'beaconPage' => 'account']);
});

// -- cart (§5)
route('GET', '/cart', '/cart', function () {
    $cart = session()['cart'] ?? [];
    $found = $cart ? array_column(query(array_keys($cart)), null, 'id') : [];
    $items = [];
    $total = 0;
    foreach (array_intersect_key($cart, $found) as $id => $qty) {
        $p = $found[$id];
        $items[] = ['id' => $id, 'name' => $p['name'], 'qty' => $qty, 'price' => $p['price'], 'lineTotal' => money(cents($p['price']) * $qty)];
        $total += cents($p['price']) * $qty;
    }
    fc('0');
    html('pages/cart', ['title' => 'Cart', 'empty' => !$items, 'items' => $items, 'total' => money($total), 'beaconPage' => 'cart']);
});

route('POST', '/cart/add', '/cart/add', function () {
    $p = product(intId($_POST['id'] ?? null));
    fc('0');
    if ($p === null) { text(400, "no such product\n"); return; }
    $id = session() !== null ? sessionId() : newSession('guest'); // the demo's "guest checkout"
    updateSession($id, function ($s) use ($p) { $s['cart'][$p['id']] = ($s['cart'][$p['id']] ?? 0) + 1; return $s; });
    redirect(303, safeReturn($_POST['return'] ?? null, '/cart'));
});

route('GET', '/checkout', '/checkout', function () {
    fc('0');
    redirect(303, '/cart');
});

route('POST', '/checkout', '/checkout', function () {
    $s = session();
    fc('0');
    if ($s === null || !$s['cart']) { redirect(303, '/cart'); return; }
    $found = array_column(query(array_keys($s['cart'])), null, 'id'); // the query waits outside the lock
    $order = null;
    updateSession(sessionId(), function ($s) use ($found, &$order) {
        $total = 0;
        foreach ($s['cart'] as $id => $qty) $total += cents(($found[$id] ?? product($id))['price']) * $qty;
        $order = ['number' => 1000 + count($s['orders']) + 1, 'items' => array_sum($s['cart']), 'total' => money($total)];
        $s['orders'][] = $order;
        $s['cart'] = [];
        return $s;
    });
    if ($order === null) { redirect(303, '/cart'); return; } // signed out meanwhile
    html('pages/checkout', ['title' => 'Thank you', ...$order, 'beaconPage' => 'checkout']);
});

// -- origin-driven invalidation (§8)
route('POST', '/admin/price', '/admin/price', function () {
    $body = body();
    $p = product(intId($body['id'] ?? null));
    $raw = is_int($body['price'] ?? null) || is_float($body['price'] ?? null) ? (string) $body['price'] : str($body, 'price');
    fc('0');
    if ($p === null || !preg_match('/^\d{1,6}(\.\d{1,2})?$/D', $raw)) {
        json(['error' => 'expected id (an existing product) and price (e.g. 19.99)'], 400);
        return;
    }
    query([$p['id']]);
    $price = money(cents($raw));
    apcu_store("price:{$p['id']}", $price);
    $tag = "product-{$p['id']}";
    json(['id' => $p['id'], 'price' => $price, 'tag' => $tag, 'edges' => invalidate($tag)]);
});

// Every edge at once (curl_multi, as Node's Promise.all), 5 s each at most. An edge that fails is
// reported, not fatal: the price did change.
function invalidate(string $tag): array
{
    $multi = curl_multi_init();
    $handles = [];
    foreach (EDGE_URLS as $edge) {
        $ch = curl_init("$edge/frontcache-io?action=invalidate&filter=" . rawurlencode($tag));
        curl_setopt_array($ch, [CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . FC_API_KEY], CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true, CURLOPT_TIMEOUT_MS => 5000]);
        curl_multi_add_handle($multi, $ch);
        $handles[$edge] = $ch;
    }
    do {
        $status = curl_multi_exec($multi, $running);
        if ($running) curl_multi_select($multi);
    } while ($running && $status === CURLM_OK);
    $errors = [];
    while ($info = curl_multi_info_read($multi)) $errors[spl_object_id($info['handle'])] = $info['result'];
    $edges = [];
    foreach ($handles as $edge => $ch) {
        $error = $errors[spl_object_id($ch)] ?? CURLE_OK;
        $code = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $edges[] = $error === CURLE_OK ? ['url' => $edge, 'ok' => $code >= 200 && $code < 300, 'status' => $code]
            : ['url' => $edge, 'ok' => false, 'error' => curl_strerror($error)];
    }
    return $edges;
}

// -- the rest
route('GET', '/robots.txt', '/robots.txt', function () {
    fc('1d');
    text(200, "User-agent: *\nDisallow: /no-crawl/\n");
});

// Instrumentation (§6): never counted, never subject to chaos, and never reachable through the edge
// (a guard rule answers 404 there).
route('GET', '/health', null, fn() => text(200, "ok\n"));
route('GET', '/origin/stats', null, fn() => json(stats()));
route('POST', '/origin/stats/reset', null, function () { resetStats(); json(stats()); });
route('GET', '/origin/chaos', null, fn() => json(chaos()));
route('POST', '/origin/chaos', null, function () {
    $body = body();
    $mode = $body['mode'] ?? null;
    if (!in_array($mode, ['ok', 'slow', 'error', 'down'], true)) { json(['error' => 'mode is one of ok, slow, error, down'], 400); return; }
    $path = $body['path'] ?? '/';
    if (!is_string($path) || !str_starts_with($path, '/')) { json(['error' => 'path is a prefix starting with /'], 400); return; }
    $ms = $body['ms'] ?? 3000;
    $ms = is_numeric($ms) && $ms >= 0 ? $ms + 0 : 3000;
    $chaos = ['mode' => $mode, 'ms' => $mode === 'slow' ? $ms : 0, 'path' => $path];
    apcu_store('chaos', $chaos);
    json($chaos);
});

// /static/*: through PHP rather than Apache, so it carries its maxage, is counted, and never
// answers 304 (Node serves it with ETag and Last-Modified off). A missing file is counted here and
// then answered as not found.
function serveStatic(string $method, string $rel): bool
{
    countRequest('GET /static/*');
    $dir = ROOT . '/static/';
    $file = realpath($dir . rawurldecode($rel));
    if (($method !== 'GET' && $method !== 'HEAD') || $file === false || !str_starts_with($file, $dir) || !is_file($file)) return false;
    $types = ['css' => 'text/css; charset=utf-8', 'js' => 'text/javascript; charset=utf-8', 'svg' => 'image/svg+xml'];
    fc('30d');
    send(200, $types[pathinfo($file, PATHINFO_EXTENSION)] ?? 'application/octet-stream', file_get_contents($file));
    return true;
}

// ---- dispatch -------------------------------------------------------------------------------
function dispatch(string $method, string $path): void
{
    global $routes;
    foreach ($routes as [$routeMethod, $regex, $name, $handler]) {
        if (!preg_match($regex, $path, $m) || ($routeMethod !== $method && !($routeMethod === 'GET' && $method === 'HEAD'))) continue;
        if ($name !== null) {
            countRequest("$routeMethod $name");
            $c = chaos();
            if (str_starts_with($path, $c['path'])) {
                if ($c['mode'] === 'slow') sleepMs($c['ms']);
                if ($c['mode'] === 'error') { text(500, "chaos: error\n"); return; }
                // down: no response at all. Nothing has been written yet, so this process kills
                // itself (SIGKILL, signal 9), the kernel closes the socket, and the client sees the
                // connection end with no reply (curl: "Empty reply from server"). Apache's parent
                // notices the missing child and starts a new one.
                if ($c['mode'] === 'down') posix_kill(getmypid(), 9);
            }
        }
        $handler(...array_map('rawurldecode', array_slice($m, 1)));
        return;
    }
    if (str_starts_with($path, '/static/') && serveStatic($method, substr($path, strlen('/static/')))) return;
    // Anything else - including the honeypot's /no-crawl/, which a guard rule answers at the edge.
    countRequest('* (not found)');
    notFound();
}

try {
    epoch(); // the first request after a start (the health check) sets `since`
    dispatch($_SERVER['REQUEST_METHOD'], explode('?', $_SERVER['REQUEST_URI'], 2)[0]);
} catch (Throwable $e) {
    error_log((string) $e);
    text(500, "origin error\n");
}
