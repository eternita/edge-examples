// Edge Supply - the Rust origin, an implementation of ../../SPEC.md that answers like the Node
// reference (../node/server.js) byte for byte, render stamps aside.
//
// Everything a reader would recognise from their own app lives here: routing (axum), the session
// and cart, and the response headers that tell Frontcache what to cache. The markup is in
// ../../templates and the catalogue in ../../data, shared with every other origin language, so
// this file holds only what is per language. Section numbers (§) are SPEC.md's. Beside it,
// mustache.rs renders the templates exactly as the Node origin's mustache.js does.
//
// One process, tokio's multi-threaded runtime. The mutable state (sessions, prices, counters,
// chaos) sits behind one mutex that is never held across an `.await`, so a request sleeping
// through a slow "query" or chaos never holds up another.
mod mustache;

use axum::{
    Form, Json, Router,
    body::Body,
    extract::{FromRequest, FromRequestParts, MatchedPath, Path, Query, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header, request::Parts},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use http_body_util::Empty;
use hyper::body::{Bytes, Incoming};
use hyper_util::{client::legacy::{Client, connect::HttpConnector}, rt::{TokioExecutor, TokioIo}};
use serde_json::{Map, Value, json};
use std::{collections::HashMap, ops::Deref, path::PathBuf, sync::{Arc, Mutex, MutexGuard}, time::{Duration, SystemTime, UNIX_EPOCH}};
use tower::ServiceExt;

// ---- configuration (§2) ---------------------------------------------------------------------
const LANG: &str = "rust";
const SESSION_COOKIE: &str = "shop_session";
const SEARCH_DELAY: Duration = Duration::from_millis(800);

struct Config { root: PathBuf, port: u16, delay: Duration, edges: Vec<String>, api_key: String, combine: bool }

fn config() -> Config {
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    Config {
        root: env("SHOP_ROOT").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")),
        port: env("PORT").and_then(|v| v.parse().ok()).unwrap_or(8000),
        delay: Duration::from_millis(env("ORIGIN_DELAY_MS").and_then(|v| v.parse().ok()).unwrap_or(150)),
        edges: env("EDGE_URLS").unwrap_or("http://edge:9080".into()).split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
        api_key: env("FC_API_KEY").unwrap_or("CHANGE_ME".into()),
        combine: env("COMBINE").is_none_or(|v| v.to_lowercase() != "off"),
    }
}

// ---- templates and data (§3) ----------------------------------------------------------------
#[derive(Clone, serde::Deserialize, serde::Serialize)]
struct Category { slug: String, name: String, color: String }

#[derive(Clone, serde::Deserialize)]
struct Product { id: i64, category: String, name: String, price: String, stock: i64, color: String, specs: Specs }

#[derive(Clone, serde::Deserialize, serde::Serialize)]
struct Specs { material: String, weight: String, warranty: String, sku: String }

#[derive(serde::Deserialize)]
struct Catalogue { categories: Vec<Category>, products: Vec<Product> }

struct Session { name: String, cart: Vec<(i64, u64)>, orders: Vec<Value> } // cart in insertion order, like a JS Map

#[derive(Clone)]
struct Chaos { mode: String, ms: u64, path: String }

struct Stats { since: u128, requests: Map<String, Value>, queries: u64, batches: u64, parts: u64, beacons: u64 }

impl Stats {
    fn new() -> Stats { Stats { since: now_ms(), requests: Map::new(), queries: 0, batches: 0, parts: 0, beacons: 0 } }
}

/// What changes while the store runs. One lock, held for a few statements at a time.
struct Shared { prices: HashMap<i64, String>, sessions: HashMap<String, Session>, stats: Stats, chaos: Chaos }

struct Inner { cfg: Config, templates: mustache::Templates, catalogue: Catalogue, shared: Mutex<Shared>, client: Client<HttpConnector, Empty<Bytes>> }

#[derive(Clone)]
struct App(Arc<Inner>);

impl Deref for App {
    type Target = Inner;
    fn deref(&self) -> &Inner { &self.0 }
}

impl App {
    fn load(cfg: Config) -> App {
        let templates = mustache::Templates::load(&cfg.root.join("templates")).unwrap_or_else(|e| panic!("templates: {e}"));
        let raw = std::fs::read_to_string(cfg.root.join("data/products.json")).expect("data/products.json");
        let catalogue: Catalogue = serde_json::from_str(&raw).expect("data/products.json");
        let prices = catalogue.products.iter().map(|p| (p.id, p.price.clone())).collect();
        let chaos = Chaos { mode: "ok".into(), ms: 0, path: "/".into() };
        let shared = Mutex::new(Shared { prices, sessions: HashMap::new(), stats: Stats::new(), chaos });
        let client = Client::builder(TokioExecutor::new()).build_http();
        App(Arc::new(Inner { cfg, templates, catalogue, shared, client }))
    }

    fn lock(&self) -> MutexGuard<'_, Shared> { self.shared.lock().unwrap_or_else(|e| e.into_inner()) }

    fn count(&self, key: &str) {
        let mut shared = self.lock();
        let requests = &mut shared.stats.requests;
        let n = requests.get(key).and_then(Value::as_u64).unwrap_or(0);
        requests.insert(key.to_string(), json!(n + 1));
    }

    // One "database query": what makes an origin render cost something on a laptop. Every route
    // that reads the catalogue calls it exactly once, whatever the number of products it reads (§6.1).
    async fn query(&self, ids: &[i64]) -> Vec<Product> {
        self.lock().stats.queries += 1;
        if !self.cfg.delay.is_zero() { tokio::time::sleep(self.cfg.delay).await; }
        let shared = self.lock();
        let mut found = Vec::new();
        for id in ids {
            if let Some(p) = self.catalogue.products.iter().find(|p| p.id == *id) {
                found.push(Product { price: shared.prices[id].clone(), ..p.clone() });
            }
        }
        found
    }

    fn category_name(&self, slug: &str) -> Option<&str> {
        self.catalogue.categories.iter().find(|c| c.slug == slug).map(|c| c.name.as_str())
    }

    fn ids_in(&self, slug: &str) -> Vec<i64> {
        self.catalogue.products.iter().filter(|p| p.category == slug).map(|p| p.id).collect()
    }

    /// A page or fragment: the view gets `rendered` and `combine` (§3) unless it sets them itself.
    fn render(&self, template: &str, view: Value) -> String {
        let mut full = Map::new();
        full.insert("rendered".into(), json!(rendered()));
        full.insert("combine".into(), json!(self.cfg.combine));
        if let Value::Object(v) = view { full.extend(v); }
        self.templates.render(template, &Value::Object(full))
    }

    fn session_id(&self, headers: &HeaderMap) -> Option<String> {
        let id = cookie(headers, SESSION_COOKIE)?;
        self.lock().sessions.contains_key(&id).then_some(id)
    }
}

// ---- helpers --------------------------------------------------------------------------------
fn now_ms() -> u128 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() }

fn rendered() -> String {
    let t = (now_ms() % 86_400_000) as u64;
    format!("{:02}:{:02}:{:02}.{:03} by {LANG}", t / 3_600_000, t / 60_000 % 60, t / 1000 % 60, t % 1000)
}

/// `Date.prototype.toISOString()`: days since 1970 to a civil date (Howard Hinnant's algorithm).
fn iso(ms: u128) -> String {
    let (days, t) = ((ms / 86_400_000) as i64, (ms % 86_400_000) as u64);
    let z = days + 719_468;
    let (era, doe) = (z.div_euclid(146_097), z.rem_euclid(146_097));
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", t / 3_600_000, t / 60_000 % 60, t / 1000 % 60, t % 1000)
}

fn cents(price: &str) -> i64 { (price.parse::<f64>().unwrap_or(0.0) * 100.0).round() as i64 }
fn money(c: i64) -> String { format!("{}.{:02}", c / 100, c % 100) }

fn initials(name: &str) -> String {
    name.split_whitespace().filter_map(|w| w.chars().next()).take(2).collect::<String>().to_uppercase()
}

fn product_view(p: &Product) -> Value {
    json!({ "id": p.id, "name": p.name, "price": p.price, "color": p.color, "initials": initials(&p.name), "category": p.category })
}

fn ids_view(ids: &[i64]) -> Value { ids.iter().map(|id| json!({ "id": id })).collect() }

/// Query-string and body parameters, by name.
type Params = HashMap<String, String>;

/// A product id from a parameter: an unparsable one is simply no product.
fn id_param(v: Option<&String>) -> Vec<i64> { v.and_then(|s| s.parse().ok()).into_iter().collect() }

/// A relative path on this site, or the fallback - never a redirect to somewhere else (§5).
fn safe_return(v: Option<&String>, fallback: &str) -> String {
    match v {
        Some(s) if s.starts_with('/') && !s[1..].starts_with(['/', '\\']) && !s.contains(char::is_control) => s.clone(),
        _ => fallback.to_string(),
    }
}

fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let cookies = headers.get_all(header::COOKIE).into_iter().filter_map(|v| v.to_str().ok());
    cookies.flat_map(|v| v.split(';')).filter_map(|c| c.split_once('=')).filter(|(k, _)| k.trim() == name).last().map(|(_, v)| v.trim().to_string())
}

fn new_session_id() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("getrandom");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn session_cookie(id: &str) -> String { format!("{SESSION_COOKIE}={id}; Path=/; HttpOnly; SameSite=Lax") }

// ---- responses ------------------------------------------------------------------------------
fn respond(status: StatusCode, content_type: &'static str, body: impl Into<Body>) -> Response {
    let mut res = Response::new(body.into());
    *res.status_mut() = status;
    res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    res
}

fn html(status: StatusCode, body: String) -> Response { respond(status, "text/html; charset=utf-8", body) }
fn text(status: StatusCode, body: &'static str) -> Response { respond(status, "text/plain; charset=utf-8", body) }
fn json_response(status: StatusCode, v: &Value) -> Response { respond(status, "application/json; charset=utf-8", v.to_string()) }

fn set(res: &mut Response, name: &'static str, value: &str) {
    if let Ok(v) = HeaderValue::from_str(value) { res.headers_mut().append(name, v); }
}

// The cache contract (§4): what the edge may do with this response.
fn fc(mut res: Response, maxage: &'static str, tags: Option<String>, refresh: bool) -> Response {
    set(&mut res, "x-frontcache-component-maxage", maxage);
    if let Some(tags) = tags { set(&mut res, "x-frontcache-component-tags", &tags); }
    if refresh { set(&mut res, "x-frontcache-component-refresh", "soft"); }
    res
}

fn not_found_page(app: &App) -> Response {
    fc(html(StatusCode::NOT_FOUND, app.render("pages/not-found", json!({ "title": "Not found", "beaconPage": "not-found" }))), "0", None, false)
}

fn no_such_product() -> Response { fc(text(StatusCode::NOT_FOUND, "no such product\n"), "0", None, false) }

/// A redirect to a relative Location (§5): the edge rewrites it onto the public host.
fn redirect(status: StatusCode, location: &str) -> Response {
    let mut res = Response::new(Body::empty());
    *res.status_mut() = status;
    set(&mut res, "location", location);
    res
}

// ---- counting and chaos (§6) ----------------------------------------------------------------

/// The response marker for chaos `down`: the connection loop in main() sees it and hangs up.
#[derive(Clone, Debug)]
struct HangUp;
impl std::fmt::Display for HangUp {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("chaos: down") }
}
impl std::error::Error for HangUp {}

/// Every route of §4 takes this as its first argument. It counts the request by its route
/// (§6.1) - axum's MatchedPath spells the route as SPEC does, `/p/{id}` - and applies chaos (§6.2)
/// to the requests under chaos.path. The not-found fallback does not take it, so a method a path
/// has no handler for counts as `* (not found)` (SPEC §6.1), as it does on the Node origin.
struct Counted;

impl FromRequestParts<App> for Counted {
    type Rejection = Response;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Counted, Response> {
        let route = parts.extensions.get::<MatchedPath>().map_or("?", |m| m.as_str());
        let method = if parts.method == Method::HEAD { "GET" } else { parts.method.as_str() };
        app.count(&format!("{method} {route}"));
        let chaos = app.lock().chaos.clone();
        if parts.uri.path().starts_with(&chaos.path) {
            match chaos.mode.as_str() {
                "slow" => tokio::time::sleep(Duration::from_millis(chaos.ms)).await,
                "error" => return Err(text(StatusCode::INTERNAL_SERVER_ERROR, "chaos: error\n")),
                "down" => { let mut r = Response::default(); r.extensions_mut().insert(HangUp); return Err(r); }
                _ => {}
            }
        }
        Ok(Counted)
    }
}

/// A POST body, form or JSON: the store's forms post the one, and `/admin/price` and
/// `/origin/chaos` take either. JSON numbers are read as their text (`"price": 19.5`).
struct Fields(Params);

impl FromRequest<App> for Fields {
    type Rejection = Response;
    async fn from_request(req: Request, app: &App) -> Result<Fields, Response> {
        let content_type = req.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
        if content_type.starts_with("application/json") {
            let Json(body) = Json::<Map<String, Value>>::from_request(req, app).await.map_err(IntoResponse::into_response)?;
            Ok(Fields(body.into_iter().filter_map(|(k, v)| match v {
                Value::String(s) => Some((k, s)),
                Value::Number(n) => Some((k, n.to_string())),
                _ => None,
            }).collect()))
        } else if content_type.starts_with("application/x-www-form-urlencoded") {
            let Form(body) = Form::<Params>::from_request(req, app).await.map_err(IntoResponse::into_response)?;
            Ok(Fields(body))
        } else {
            Ok(Fields(Params::new()))
        }
    }
}

// ---- pages (§4) -----------------------------------------------------------------------------
async fn home(_: Counted, State(app): State<App>) -> Response {
    let featured: Vec<i64> = app.catalogue.categories.iter().flat_map(|c| app.ids_in(&c.slug).into_iter().take(2)).collect();
    app.query(&featured).await;
    let view = json!({ "title": "Home", "beaconPage": "home", "featured": ids_view(&featured), "categories": app.catalogue.categories });
    fc(html(StatusCode::OK, app.render("pages/home", view)), "10m", Some("home".into()), false)
}

async fn category(_: Counted, State(app): State<App>, Path(slug): Path<String>) -> Response {
    let Some(name) = app.category_name(&slug) else { return not_found_page(&app) };
    let ids = app.ids_in(&slug);
    app.query(&ids).await;
    let view = json!({ "title": name, "name": name, "count": ids.len(), "products": ids_view(&ids), "beaconPage": format!("category-{slug}") });
    fc(html(StatusCode::OK, app.render("pages/category", view)), "bot:1d, guest:10m", Some(format!("category-{slug}")), false)
}

async fn product(_: Counted, State(app): State<App>, Path(raw): Path<String>) -> Response {
    let found = app.query(&id_param(Some(&raw))).await;
    // `/p/07` is not `/p/7`: only the id as written in the catalogue is a page.
    let Some(p) = found.into_iter().next().filter(|p| p.id.to_string() == raw) else { return not_found_page(&app) };
    let mut view = product_view(&p);
    view["title"] = json!(p.name);
    view["categoryName"] = json!(app.category_name(&p.category));
    view["beaconPage"] = json!(format!("product-{}", p.id));
    fc(html(StatusCode::OK, app.render("pages/product", view)), "bot:30d, guest:1h", Some(format!("product-{}", p.id)), true)
}

async fn search(_: Counted, State(app): State<App>, Query(params): Query<Params>) -> Response {
    let q: String = params.get("q").map_or("", |q| q.trim()).chars().take(100).collect();
    tokio::time::sleep(SEARCH_DELAY).await; // the one slow query of the store: chapter 13's target
    app.lock().stats.queries += 1;
    let needle = q.to_lowercase();
    let results: Vec<i64> = if needle.is_empty() { Vec::new() } else {
        app.catalogue.products.iter().filter(|p| p.name.to_lowercase().contains(&needle)).take(24).map(|p| p.id).collect()
    };
    let view = json!({ "title": "Search", "q": q, "hasQuery": !q.is_empty(), "count": results.len(), "results": ids_view(&results), "beaconPage": "search" });
    fc(html(StatusCode::OK, app.render("pages/search", view)), "0", None, false)
}

// ---- fragments (§4) -------------------------------------------------------------------------
async fn header_fragment(_: Counted, State(app): State<App>) -> Response {
    fc(html(StatusCode::OK, app.render("fragments/header", json!({ "categories": app.catalogue.categories }))), "1d", Some("layout".into()), false)
}

async fn greeting(_: Counted, State(app): State<App>, headers: HeaderMap) -> Response {
    let name = app.session_id(&headers).and_then(|id| app.lock().sessions.get(&id).map(|s| s.name.clone()));
    let view = json!({ "signedIn": name.is_some(), "name": name });
    fc(html(StatusCode::OK, app.render("fragments/greeting", view)), "0", None, false)
}

async fn cart_badge(_: Counted, State(app): State<App>, headers: HeaderMap) -> Response {
    let count: u64 = app.session_id(&headers).and_then(|id| app.lock().sessions.get(&id).map(|s| s.cart.iter().map(|l| l.1).sum())).unwrap_or(0);
    fc(html(StatusCode::OK, app.render("fragments/cart-badge", json!({ "count": count }))), "0", None, false)
}

async fn product_card(_: Counted, State(app): State<App>, Query(params): Query<Params>) -> Response {
    if params.contains_key("fc-combine") { return combined_product_cards(&app, &params).await; }
    let Some(p) = app.query(&id_param(params.get("id"))).await.pop() else { return no_such_product() };
    fc(html(StatusCode::OK, app.render("fragments/product-card", product_view(&p))), "1h", Some(format!("product-{}", p.id)), false)
}

// Include combining (§7; include-combining.md §4-§5): N cards, one origin request, ONE query.
async fn combined_product_cards(app: &App, params: &Params) -> Response {
    let n = params.get("fc-parts").and_then(|n| n.parse::<usize>().ok()).filter(|n| (1..=100).contains(n));
    let (Some(n), Some("1")) = (n, params.get("fc-combine").map(String::as_str)) else {
        return text(StatusCode::BAD_REQUEST, "bad combined request\n");
    };
    let mut parts = Vec::new();
    for i in 0..n {
        let Some(part) = params.get(&format!("fc-part-{i}")) else {
            return respond(StatusCode::BAD_REQUEST, "text/plain; charset=utf-8", format!("missing fc-part-{i}\n"));
        };
        parts.push(part.clone());
    }
    // Each part is a member's own query string (`id=7`), and its `id` names the card.
    let ids: Vec<Option<i64>> = parts.iter()
        .map(|part| form_urlencoded::parse(part.as_bytes()).find(|(k, _)| k == "id").and_then(|(_, v)| v.parse().ok()))
        .collect();
    let found = app.query(&ids.iter().flatten().copied().collect::<Vec<_>>()).await;
    { let mut shared = app.lock(); shared.stats.batches += 1; shared.stats.parts += n as u64; }
    let stamp = rendered();
    let parts: Vec<Value> = parts.into_iter().zip(ids).map(|(q, id)| match found.iter().find(|p| Some(p.id) == id) {
        None => json!({ "q": q, "status": 404, "headers": {}, "body": "" }),
        Some(p) => {
            let mut view = product_view(p);
            view["rendered"] = json!(stamp);
            json!({
                "q": q,
                "status": 200,
                "headers": {
                    "Content-Type": ["text/html; charset=utf-8"],
                    "x-frontcache-component-maxage": ["1h"],
                    "x-frontcache-component-tags": [format!("product-{}", p.id)],
                },
                "body": app.templates.render("fragments/product-card", &view),
            })
        }
    }).collect();
    let mut res = json_response(StatusCode::OK, &json!({ "v": 1, "parts": parts }));
    set(&mut res, "x-frontcache-combine", "1");
    res
}

async fn stock(_: Counted, State(app): State<App>, Query(params): Query<Params>) -> Response {
    let Some(p) = app.query(&id_param(params.get("id"))).await.pop() else { return no_such_product() };
    let view = json!({ "stock": p.stock, "out": p.stock == 0, "low": p.stock > 0 && p.stock <= 5, "plenty": p.stock > 5 });
    // soft: once the 10 s are up, the edge keeps serving the old line while ONE request refreshes it
    fc(html(StatusCode::OK, app.render("fragments/stock", view)), "10s", Some(format!("stock-{}", p.id)), true)
}

async fn specs(_: Counted, State(app): State<App>, Query(params): Query<Params>) -> Response {
    let Some(p) = app.query(&id_param(params.get("id"))).await.pop() else { return no_such_product() };
    let mut view = json!(p.specs);
    view["name"] = json!(p.name);
    view["price"] = json!(p.price);
    fc(html(StatusCode::OK, app.render("fragments/specs", view)), "30d", Some(format!("product-{}", p.id)), false)
}

async fn promo(_: Counted, State(app): State<App>) -> Response {
    fc(html(StatusCode::OK, app.render("fragments/promo", json!({}))), "1d", Some("promo".into()), false)
}

async fn beacon(_: Counted, State(app): State<App>) -> Response {
    app.lock().stats.beacons += 1;
    fc(text(StatusCode::OK, ""), "0", None, false)
}

// ---- sign-in (§5) ---------------------------------------------------------------------------
async fn login_page(_: Counted, State(app): State<App>, Query(params): Query<Params>) -> Response {
    let view = json!({ "title": "Sign in", "returnTo": safe_return(params.get("return"), "/account"), "beaconPage": "login" });
    fc(html(StatusCode::OK, app.render("pages/login", view)), "0", None, false)
}

async fn login(_: Counted, State(app): State<App>, Fields(body): Fields) -> Response {
    let name: String = body.get("name").map_or("", |n| n.trim()).chars().take(40).collect();
    let return_to = safe_return(body.get("return"), "/account");
    if name.is_empty() {
        let view = json!({ "title": "Sign in", "returnTo": return_to, "error": "Any name will do, but it cannot be empty.", "beaconPage": "login" });
        return fc(html(StatusCode::BAD_REQUEST, app.render("pages/login", view)), "0", None, false);
    }
    let id = new_session_id();
    app.lock().sessions.insert(id.clone(), Session { name, cart: Vec::new(), orders: Vec::new() });
    let mut res = fc(redirect(StatusCode::SEE_OTHER, &return_to), "0", None, false);
    set(&mut res, "set-cookie", &session_cookie(&id));
    res
}

async fn logout(_: Counted, State(app): State<App>, headers: HeaderMap) -> Response {
    if let Some(id) = cookie(&headers, SESSION_COOKIE) { app.lock().sessions.remove(&id); }
    let mut res = fc(redirect(StatusCode::SEE_OTHER, "/"), "0", None, false);
    set(&mut res, "set-cookie", &format!("{SESSION_COOKIE}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"));
    res
}

async fn account(_: Counted, State(app): State<App>, headers: HeaderMap) -> Response {
    let session = app.session_id(&headers).and_then(|id| app.lock().sessions.get(&id).map(|s| (s.name.clone(), s.orders.clone())));
    let Some((name, orders)) = session else { return fc(redirect(StatusCode::FOUND, "/login?return=%2Faccount"), "0", None, false) };
    let view = json!({ "title": "Account", "name": name, "hasOrders": !orders.is_empty(), "orders": orders, "beaconPage": "account" });
    fc(html(StatusCode::OK, app.render("pages/account", view)), "0", None, false)
}

// ---- cart (§5) ------------------------------------------------------------------------------
async fn cart(_: Counted, State(app): State<App>, headers: HeaderMap) -> Response {
    let lines = app.session_id(&headers).and_then(|id| app.lock().sessions.get(&id).map(|s| s.cart.clone())).unwrap_or_default();
    let found = if lines.is_empty() { Vec::new() } else { app.query(&lines.iter().map(|l| l.0).collect::<Vec<_>>()).await };
    let mut total = 0;
    let items: Vec<Value> = lines.iter().filter_map(|(id, qty)| {
        let p = found.iter().find(|p| p.id == *id)?;
        total += cents(&p.price) * *qty as i64;
        Some(json!({ "id": id, "name": p.name, "qty": qty, "price": p.price, "lineTotal": money(cents(&p.price) * *qty as i64) }))
    }).collect();
    let view = json!({ "title": "Cart", "empty": items.is_empty(), "items": items, "total": money(total), "beaconPage": "cart" });
    fc(html(StatusCode::OK, app.render("pages/cart", view)), "0", None, false)
}

async fn cart_add(_: Counted, State(app): State<App>, headers: HeaderMap, Fields(body): Fields) -> Response {
    let Some(id) = id_param(body.get("id")).pop().filter(|id| app.catalogue.products.iter().any(|p| p.id == *id)) else {
        return fc(text(StatusCode::BAD_REQUEST, "no such product\n"), "0", None, false);
    };
    let mut new_cookie = None;
    {
        let mut shared = app.lock();
        let sid = cookie(&headers, SESSION_COOKIE).filter(|sid| shared.sessions.contains_key(sid)).unwrap_or_else(|| {
            // A visitor who adds to the cart gets a session: the demo's "guest checkout".
            let sid = new_session_id();
            shared.sessions.insert(sid.clone(), Session { name: "guest".into(), cart: Vec::new(), orders: Vec::new() });
            new_cookie = Some(session_cookie(&sid));
            sid
        });
        let cart = &mut shared.sessions.get_mut(&sid).expect("session").cart;
        match cart.iter_mut().find(|l| l.0 == id) { Some(line) => line.1 += 1, None => cart.push((id, 1)) }
    }
    let mut res = fc(redirect(StatusCode::SEE_OTHER, &safe_return(body.get("return"), "/cart")), "0", None, false);
    if let Some(c) = new_cookie { set(&mut res, "set-cookie", &c); }
    res
}

async fn checkout_page(_: Counted) -> Response {
    fc(redirect(StatusCode::SEE_OTHER, "/cart"), "0", None, false)
}

async fn checkout(_: Counted, State(app): State<App>, headers: HeaderMap) -> Response {
    let sid = app.session_id(&headers);
    let lines = sid.as_ref().and_then(|id| app.lock().sessions.get(id).map(|s| s.cart.clone())).unwrap_or_default();
    let Some(sid) = sid.filter(|_| !lines.is_empty()) else { return fc(redirect(StatusCode::SEE_OTHER, "/cart"), "0", None, false) };
    let found = app.query(&lines.iter().map(|l| l.0).collect::<Vec<_>>()).await;
    let price = |id: i64| found.iter().find(|p| p.id == id).map_or(0, |p| cents(&p.price));
    let total: i64 = lines.iter().map(|(id, qty)| price(*id) * *qty as i64).sum();
    let count: u64 = lines.iter().map(|l| l.1).sum();
    let order = {
        let mut shared = app.lock();
        let Some(s) = shared.sessions.get_mut(&sid) else { return fc(redirect(StatusCode::SEE_OTHER, "/cart"), "0", None, false) };
        let order = json!({ "number": 1000 + s.orders.len() + 1, "items": count, "total": money(total) });
        s.orders.push(order.clone());
        s.cart.clear();
        order
    };
    let mut view = order;
    view["title"] = json!("Thank you");
    view["beaconPage"] = json!("checkout");
    fc(html(StatusCode::OK, app.render("pages/checkout", view)), "0", None, false)
}

// ---- origin-driven invalidation (§8) --------------------------------------------------------
async fn admin_price(_: Counted, State(app): State<App>, Fields(body): Fields) -> Response {
    let raw = body.get("price").cloned().unwrap_or_default();
    let (int, frac) = raw.split_once('.').unwrap_or((&raw, "0"));
    let well_formed = (1..=6).contains(&int.len()) && (1..=2).contains(&frac.len()) && int.bytes().chain(frac.bytes()).all(|b| b.is_ascii_digit());
    let Some(id) = id_param(body.get("id")).pop().filter(|id| well_formed && app.catalogue.products.iter().any(|p| p.id == *id)) else {
        return fc(json_response(StatusCode::BAD_REQUEST, &json!({ "error": "expected id (an existing product) and price (e.g. 19.99)" })), "0", None, false);
    };
    app.query(&[id]).await;
    let price = money(cents(&raw));
    app.lock().prices.insert(id, price.clone());
    let tag = format!("product-{id}");
    // Every edge at once, each with its own 5 s; one that is down is reported, not fatal.
    let calls: Vec<_> = app.cfg.edges.iter().map(|edge| tokio::spawn(invalidate(app.clone(), edge.clone(), tag.clone()))).collect();
    let mut edges = Vec::new();
    for call in calls { edges.push(call.await.unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() }))); }
    fc(json_response(StatusCode::OK, &json!({ "id": id, "price": price, "tag": tag, "edges": edges })), "0", None, false)
}

// The edges' management API is plain HTTP on the compose network (the server image terminates no
// TLS), so hyper's client is enough: no TLS stack in the image.
async fn invalidate(app: App, edge: String, tag: String) -> Value {
    let url = format!("{edge}/frontcache-io?action=invalidate&filter={tag}");
    let request = url.parse::<Uri>().ok().filter(|u| u.scheme_str() == Some("http") && u.host().is_some()).and_then(|uri| {
        hyper::Request::get(uri).header(header::AUTHORIZATION, format!("Bearer {}", app.cfg.api_key)).body(Empty::new()).ok()
    });
    let Some(request) = request else { return json!({ "url": edge, "ok": false, "error": format!("not an http:// URL: {url}") }) };
    match tokio::time::timeout(Duration::from_secs(5), app.client.request(request)).await {
        Ok(Ok(res)) => json!({ "url": edge, "ok": res.status().is_success(), "status": res.status().as_u16() }),
        Ok(Err(e)) => {
            // hyper's error says "client error (Connect)"; the cause underneath says why
            let mut error = e.to_string();
            let mut cause = std::error::Error::source(&e);
            while let Some(c) = cause { error = format!("{error}: {c}"); cause = c.source(); }
            json!({ "url": edge, "ok": false, "error": error })
        }
        Err(_) => json!({ "url": edge, "ok": false, "error": "timed out after 5 s" }),
    }
}

// ---- the rest -------------------------------------------------------------------------------
async fn robots(_: Counted) -> Response {
    fc(text(StatusCode::OK, "User-agent: *\nDisallow: /no-crawl/\n"), "1d", None, false)
}

// /static/*: the shared files under static/, cached by the edge for 30 days. Not subject to chaos
// (the Node origin serves them outside its routes too); a file that is not there is not found.
async fn static_file(State(app): State<App>, Path(file): Path<String>) -> Response {
    app.count("GET /static/*");
    if file.split('/').any(|segment| segment.is_empty() || segment.starts_with('.')) { return not_found(State(app)).await; } // no `..`, no dotfiles
    let path = app.cfg.root.join("static").join(&file);
    let content_type = match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "css" => "text/css; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };
    match tokio::fs::read(&path).await {
        Ok(bytes) => fc(respond(StatusCode::OK, content_type, bytes), "30d", None, false),
        Err(_) => not_found(State(app)).await,
    }
}

// Instrumentation (§6): never counted, never subject to chaos, and never reachable through the
// edge (a guard rule answers 404 there).
async fn health() -> Response { text(StatusCode::OK, "ok\n") }

fn chaos_json(c: &Chaos) -> Value { json!({ "mode": c.mode, "ms": c.ms, "path": c.path }) }

fn stats_json(app: &App) -> Value {
    let shared = app.lock();
    let s = &shared.stats;
    json!({
        "lang": LANG,
        "since": iso(s.since),
        "requests": s.requests,
        "queries": s.queries,
        "combine": { "batches": s.batches, "parts": s.parts },
        "beacons": s.beacons,
        "chaos": chaos_json(&shared.chaos),
    })
}

async fn origin_stats(State(app): State<App>) -> Response { json_response(StatusCode::OK, &stats_json(&app)) }

async fn origin_stats_reset(State(app): State<App>) -> Response {
    app.lock().stats = Stats::new();
    json_response(StatusCode::OK, &stats_json(&app))
}

async fn origin_chaos(State(app): State<App>) -> Response { json_response(StatusCode::OK, &chaos_json(&app.lock().chaos)) }

async fn set_origin_chaos(State(app): State<App>, Fields(body): Fields) -> Response {
    let Some(mode) = body.get("mode").map(String::as_str).filter(|m| ["ok", "slow", "error", "down"].contains(m)) else {
        return json_response(StatusCode::BAD_REQUEST, &json!({ "error": "mode is one of ok, slow, error, down" }));
    };
    let path = match body.get("path") {
        None => "/".to_string(),
        Some(p) if p.starts_with('/') => p.clone(),
        _ => return json_response(StatusCode::BAD_REQUEST, &json!({ "error": "path is a prefix starting with /" })),
    };
    // `ms` matters only for slow, where it defaults to 3000
    let ms = if mode == "slow" { body.get("ms").and_then(|ms| ms.parse().ok()).unwrap_or(3000) } else { 0 };
    let chaos = Chaos { mode: mode.to_string(), ms, path };
    app.lock().chaos = chaos.clone();
    json_response(StatusCode::OK, &chaos_json(&chaos))
}

// Anything else - including the honeypot's /no-crawl/, which a guard rule answers at the edge.
async fn not_found(State(app): State<App>) -> Response {
    app.count("* (not found)");
    not_found_page(&app)
}

fn routes(app: App) -> Router {
    Router::new()
        .route("/", get(home))
        .route("/c/{category}", get(category))
        .route("/p/{id}", get(product))
        .route("/search", get(search))
        .route("/fragments/header", get(header_fragment))
        .route("/fragments/greeting", get(greeting))
        .route("/fragments/cart-badge", get(cart_badge))
        .route("/fragments/product-card", get(product_card))
        .route("/fragments/stock", get(stock))
        .route("/fragments/specs", get(specs))
        .route("/fragments/promo", get(promo))
        .route("/fragments/beacon", get(beacon))
        .route("/login", get(login_page).post(login))
        .route("/logout", post(logout))
        .route("/account", get(account))
        .route("/cart", get(cart))
        .route("/cart/add", post(cart_add))
        .route("/checkout", get(checkout_page).post(checkout))
        .route("/admin/price", post(admin_price))
        .route("/robots.txt", get(robots))
        .route("/static/{*file}", get(static_file))
        .route("/health", get(health))
        .route("/origin/stats", get(origin_stats))
        .route("/origin/stats/reset", post(origin_stats_reset))
        .route("/origin/chaos", get(origin_chaos).post(set_origin_chaos))
        // A known path with the wrong method is the 404 page (SPEC §4: any unknown path), not axum's 405.
        .method_not_allowed_fallback(not_found)
        .fallback(not_found)
        .with_state(app)
}

// ---- the server -----------------------------------------------------------------------------

// The image has no shell and no wget, so the HEALTHCHECK runs the binary: `edge-supply-origin healthcheck`.
fn healthcheck() -> i32 {
    use std::io::{Read, Write};
    let port = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8000u16);
    let check = || -> std::io::Result<bool> {
        let mut s = std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(2))?;
        s.set_read_timeout(Some(Duration::from_secs(2)))?;
        s.write_all(b"GET /health HTTP/1.0\r\nHost: localhost\r\n\r\n")?;
        let mut status = [0u8; 12];
        s.read_exact(&mut status)?;
        Ok(&status[9..] == b"200")
    };
    if check().unwrap_or(false) { 0 } else { 1 }
}

async fn shutdown_signal() {
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("SIGTERM handler");
    tokio::select! { _ = term.recv() => {}, _ = tokio::signal::ctrl_c() => {} }
}

#[tokio::main]
async fn main() {
    if std::env::args().nth(1).as_deref() == Some("healthcheck") { std::process::exit(healthcheck()); }
    let cfg = config();
    let (port, banner) = (cfg.port, format!("ORIGIN_DELAY_MS={}, COMBINE={}, edges {}", cfg.delay.as_millis(), if cfg.combine { "on" } else { "off" }, cfg.edges.join(", ")));
    let router = routes(App::load(cfg));
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await.unwrap_or_else(|e| panic!(":{port}: {e}"));
    println!("Edge Supply origin ({LANG}) on :{port}, {banner}");

    // hyper serves the connections rather than axum::serve, for chaos `down` (§6.2): the connection
    // has to close without a response, and when the service returns an error for a request, hyper
    // does exactly that - drops the connection without writing a byte.
    let graceful = hyper_util::server::graceful::GracefulShutdown::new();
    let mut shutdown = std::pin::pin!(shutdown_signal());
    loop {
        let stream = tokio::select! {
            accepted = listener.accept() => match accepted { Ok((stream, _)) => stream, Err(_) => continue },
            _ = &mut shutdown => break,
        };
        let router = router.clone();
        let service = hyper::service::service_fn(move |req: hyper::Request<Incoming>| {
            let router = router.clone();
            async move {
                let res = router.oneshot(req).await.unwrap_or_else(|never| match never {});
                if res.extensions().get::<HangUp>().is_some() { return Err(HangUp); }
                Ok(res)
            }
        });
        // Title-case header names (`Content-Type`, not hyper's `content-type`). They are case-insensitive,
        // but Frontcache 2.14.0 reads a cached page's Content-Type by its exact spelling: with lower case
        // names, a page served from the cache comes out with its <fc:include> markers unresolved.
        // Frontcache 2.15.0 fixes that; drop this line when FC_VERSION moves to it.
        let conn = hyper::server::conn::http1::Builder::new()
            .title_case_headers(true)
            .serve_connection(TokioIo::new(stream), service);
        let conn = graceful.watch(conn);
        tokio::spawn(async move { let _ = conn.await; });
    }
    drop(listener);
    tokio::select! { _ = graceful.shutdown() => {}, _ = tokio::time::sleep(Duration::from_secs(5)) => {} }
}
