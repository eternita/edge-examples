package com.example.shop;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

import org.frontcache.include.combine.CombineRequest;
import org.frontcache.include.combine.CombineResponse;
import org.springframework.http.ResponseCookie;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.annotation.ControllerAdvice;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.NoHandlerFoundException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/** The store's routes (§4), sessions and cart (§5), combining (§7) and invalidation (§8). */
@RestController
public class ShopController {

	private static final String SESSION_COOKIE = "shop_session";
	private static final long SEARCH_DELAY_MS = 800;
	private static final Pattern PRICE = Pattern.compile("^\\d{1,6}(\\.\\d{1,2})?$");
	private static final SecureRandom RANDOM = new SecureRandom();

	private final ShopApplication.Settings settings;
	private final Templates templates;
	private final Catalogue catalogue;
	private final Stats stats;
	private final ObjectMapper json;
	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

	public ShopController(ShopApplication.Settings settings, Templates templates, Catalogue catalogue, Stats stats, ObjectMapper json) {
		this.settings = settings;
		this.templates = templates;
		this.catalogue = catalogue;
		this.stats = stats;
		this.json = json;
	}

	// ---- helpers -----------------------------------------------------------------------------

	/** The cache contract (§4): what the edge may do with this response. */
	private static void fc(HttpServletResponse res, String maxage, String tags, String refresh) {
		res.setHeader("x-frontcache-component-maxage", maxage);
		if (null != tags)
			res.setHeader("x-frontcache-component-tags", tags);
		if (null != refresh)
			res.setHeader("x-frontcache-component-refresh", refresh);
	}

	private static void fc(HttpServletResponse res, String maxage) {
		fc(res, maxage, null, null);
	}

	private void html(HttpServletResponse res, int status, String template, Map<String, Object> view) throws IOException {
		Map<String, Object> model = new LinkedHashMap<>();
		model.put("rendered", Templates.rendered());
		model.put("combine", settings.combine());
		model.putAll(view);
		res.setStatus(status);
		res.setContentType("text/html; charset=utf-8");
		res.getWriter().write(templates.render(template, model));
	}

	private void html(HttpServletResponse res, String template, Map<String, Object> view) throws IOException {
		html(res, 200, template, view);
	}

	private static void text(HttpServletResponse res, int status, String body) throws IOException {
		res.setStatus(status);
		res.setContentType("text/plain; charset=utf-8");
		res.getWriter().write(body);
	}

	private void jsonBody(HttpServletResponse res, int status, Object body) throws IOException {
		res.setStatus(status);
		res.setContentType("application/json; charset=utf-8");
		res.getWriter().write(json.writeValueAsString(body));
	}

	private static void redirect(HttpServletResponse res, int status, String location) {
		res.setStatus(status);
		res.setHeader("Location", location); // relative: the edge rewrites it onto the public host (§5)
	}

	void notFound(HttpServletResponse res) throws IOException {
		fc(res, "0");
		html(res, 404, "pages/not-found", Map.of("title", "Not found", "beaconPage", "not-found"));
	}

	private static Map<String, Object> view(Object... kv) {
		Map<String, Object> m = new LinkedHashMap<>();
		for (int i = 0; i < kv.length; i += 2)
			m.put((String) kv[i], kv[i + 1]);
		return m;
	}

	private static List<Map<String, Object>> ids(List<Integer> ids) {
		return ids.stream().map(id -> Map.<String, Object>of("id", id)).toList();
	}

	/** An integer id, or -1: an id that is no product. */
	private static int id(String raw) {
		try {
			return null == raw ? -1 : Integer.parseInt(raw.trim());
		} catch (NumberFormatException e) {
			return -1;
		}
	}

	private static long cents(String price) {
		return Math.round(Double.parseDouble(price) * 100);
	}

	private static String money(long cents) {
		return String.format("%d.%02d", cents / 100, cents % 100);
	}

	/** A relative path on this site, or the fallback - never a redirect to somewhere else (§5). */
	private static String safeReturn(String v, String fallback) {
		return null != v && v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/\\") ? v : fallback;
	}

	// ---- sessions (§5): in memory, any name, no password -------------------------------------

	static final class Session {
		final String name;
		final Map<Integer, Integer> cart = new LinkedHashMap<>();
		final List<Map<String, Object>> orders = new ArrayList<>();

		Session(String name) {
			this.name = name;
		}

		synchronized int count() {
			return cart.values().stream().mapToInt(Integer::intValue).sum();
		}
	}

	private final Map<String, Session> sessions = new ConcurrentHashMap<>();

	private static String sessionId(HttpServletRequest req) {
		if (null != req.getCookies())
			for (Cookie c : req.getCookies())
				if (SESSION_COOKIE.equals(c.getName()))
					return c.getValue();
		return null;
	}

	private Session session(HttpServletRequest req) {
		String id = sessionId(req);
		return null == id ? null : sessions.get(id);
	}

	private Session newSession(HttpServletResponse res, String name) {
		byte[] bytes = new byte[16];
		RANDOM.nextBytes(bytes);
		String id = HexFormat.of().formatHex(bytes);
		Session s = new Session(name);
		sessions.put(id, s);
		res.addHeader("Set-Cookie", ResponseCookie.from(SESSION_COOKIE, id).path("/").httpOnly(true).sameSite("Lax").build().toString());
		return s;
	}

	// ---- pages -------------------------------------------------------------------------------

	@GetMapping("/")
	void home(HttpServletResponse res) throws IOException {
		List<Integer> featured = new ArrayList<>();
		for (Map<String, Object> c : catalogue.categories())
			catalogue.all().stream().filter(p -> p.category.equals(c.get("slug"))).limit(2).forEach(p -> featured.add(p.id));
		catalogue.query(featured);
		fc(res, "10m", "home", null);
		html(res, "pages/home", view("title", "Home", "beaconPage", "home", "featured", ids(featured), "categories", catalogue.categories()));
	}

	@GetMapping("/c/{category}")
	void category(@PathVariable String category, HttpServletResponse res) throws IOException {
		String name = catalogue.categoryName(category);
		if (null == name) {
			notFound(res);
			return;
		}
		List<Integer> ids = catalogue.all().stream().filter(p -> p.category.equals(category)).map(p -> p.id).toList();
		catalogue.query(ids);
		fc(res, "bot:1d, guest:10m", "category-" + category, null);
		html(res, "pages/category", view("title", name, "name", name, "count", ids.size(), "products", ids(ids), "beaconPage", "category-" + category));
	}

	@GetMapping("/p/{id}")
	void product(@PathVariable String id, HttpServletResponse res) throws IOException {
		List<Catalogue.Product> found = catalogue.query(List.of(id(id)));
		if (found.isEmpty() || !String.valueOf(found.get(0).id).equals(id)) {
			notFound(res);
			return;
		}
		Catalogue.Product p = found.get(0);
		fc(res, "bot:30d, guest:1h", "product-" + p.id, "soft");
		Map<String, Object> v = p.view();
		v.putAll(view("title", p.name, "categoryName", catalogue.categoryName(p.category), "beaconPage", "product-" + p.id));
		html(res, "pages/product", v);
	}

	@GetMapping("/search")
	void search(HttpServletRequest req, HttpServletResponse res) throws IOException {
		String q = null == req.getParameter("q") ? "" : req.getParameter("q").trim();
		if (q.length() > 100)
			q = q.substring(0, 100);
		Catalogue.sleep(SEARCH_DELAY_MS); // slow on purpose: what the rate limit of chapter 13 protects
		stats.query();
		String needle = q.toLowerCase();
		List<Integer> results = needle.isEmpty() ? List.of()
				: catalogue.all().stream().filter(p -> p.name.toLowerCase().contains(needle)).limit(24).map(p -> p.id).toList();
		fc(res, "0");
		html(res, "pages/search", view("title", "Search", "q", q, "hasQuery", !q.isEmpty(), "count", results.size(), "results", ids(results), "beaconPage", "search"));
	}

	// ---- fragments ---------------------------------------------------------------------------

	@GetMapping("/fragments/header")
	void header(HttpServletResponse res) throws IOException {
		fc(res, "1d", "layout", null);
		html(res, "fragments/header", view("categories", catalogue.categories()));
	}

	@GetMapping("/fragments/greeting")
	void greeting(HttpServletRequest req, HttpServletResponse res) throws IOException {
		Session s = session(req);
		fc(res, "0");
		html(res, "fragments/greeting", view("signedIn", null != s, "name", null == s ? "" : s.name));
	}

	@GetMapping("/fragments/cart-badge")
	void cartBadge(HttpServletRequest req, HttpServletResponse res) throws IOException {
		Session s = session(req);
		fc(res, "0");
		html(res, "fragments/cart-badge", view("count", null == s ? 0 : s.count()));
	}

	@GetMapping("/fragments/product-card")
	void productCard(HttpServletRequest req, HttpServletResponse res) throws IOException {
		if (CombineRequest.isCombined(req)) {
			combinedProductCards(req, res);
			return;
		}
		List<Catalogue.Product> found = catalogue.query(List.of(id(req.getParameter("id"))));
		if (found.isEmpty()) {
			fc(res, "0");
			text(res, 404, "no such product\n");
			return;
		}
		Catalogue.Product p = found.get(0);
		fc(res, "1h", "product-" + p.id, null);
		html(res, "fragments/product-card", p.view());
	}

	/**
	 * Include combining (§7, include-combining.md §4-§5): N cards, one origin request, ONE query.
	 *
	 * Java gets the protocol from the library: CombineRequest reads the members and CombineResponse
	 * writes the envelope and its x-frontcache-combine header. The other languages write those thirty
	 * lines themselves. What is left here is the part only the app can do: one batched lookup.
	 */
	private void combinedProductCards(HttpServletRequest req, HttpServletResponse res) throws IOException {
		List<String> queries = CombineRequest.parseQueries(req);
		if (!"1".equals(req.getParameter("fc-combine")) || null == queries || queries.isEmpty() || queries.size() > 100) {
			text(res, 400, "bad combined request\n");
			return;
		}
		for (int i = 0; i < queries.size(); i++)
			if (null == req.getParameter("fc-part-" + i)) { // a missing member is the edge's bug, not a part to guess at
				text(res, 400, "missing fc-part-" + i + "\n");
				return;
			}

		List<Integer> ids = queries.stream().map(q -> id(CombineRequest.param(CombineRequest.parseQueryString(q), "id"))).toList();
		Map<Integer, Catalogue.Product> found = catalogue.queryById(ids);
		stats.combined(queries.size());

		String stamp = Templates.rendered();
		CombineResponse out = new CombineResponse();
		for (int i = 0; i < queries.size(); i++) { // in request order: parts[i] answers fc-part-i
			Catalogue.Product p = found.get(ids.get(i));
			if (null == p) {
				out.add(queries.get(i), 404, Map.of(), "");
				continue;
			}
			Map<String, List<String>> headers = new LinkedHashMap<>();
			headers.put("Content-Type", List.of("text/html; charset=utf-8"));
			headers.put("x-frontcache-component-maxage", List.of("1h"));
			headers.put("x-frontcache-component-tags", List.of("product-" + p.id));
			Map<String, Object> v = p.view();
			v.put("rendered", stamp);
			out.add(queries.get(i), 200, headers, templates.render("fragments/product-card", v));
		}
		out.writeTo(res);
	}

	@GetMapping("/fragments/stock")
	void stock(HttpServletRequest req, HttpServletResponse res) throws IOException {
		List<Catalogue.Product> found = catalogue.query(List.of(id(req.getParameter("id"))));
		if (found.isEmpty()) {
			fc(res, "0");
			text(res, 404, "no such product\n");
			return;
		}
		Catalogue.Product p = found.get(0);
		// soft: once the 10 s are up, the edge keeps serving the old line while ONE request refreshes it
		fc(res, "10s", "stock-" + p.id, "soft");
		html(res, "fragments/stock", view("stock", p.stock, "out", p.stock == 0, "low", p.stock > 0 && p.stock <= 5, "plenty", p.stock > 5));
	}

	@GetMapping("/fragments/specs")
	void specs(HttpServletRequest req, HttpServletResponse res) throws IOException {
		List<Catalogue.Product> found = catalogue.query(List.of(id(req.getParameter("id"))));
		if (found.isEmpty()) {
			fc(res, "0");
			text(res, 404, "no such product\n");
			return;
		}
		Catalogue.Product p = found.get(0);
		fc(res, "30d", "product-" + p.id, null);
		html(res, "fragments/specs", view("name", p.name, "price", p.price(), "material", p.material, "weight", p.weight, "warranty", p.warranty, "sku", p.sku));
	}

	@GetMapping("/fragments/promo")
	void promo(HttpServletResponse res) throws IOException {
		fc(res, "1d", "promo", null);
		html(res, "fragments/promo", Map.of());
	}

	@GetMapping("/fragments/beacon")
	void beacon(HttpServletResponse res) throws IOException {
		stats.beacon();
		fc(res, "0");
		text(res, 200, "");
	}

	// ---- sign-in (§5) ------------------------------------------------------------------------

	@GetMapping("/login")
	void loginPage(HttpServletRequest req, HttpServletResponse res) throws IOException {
		fc(res, "0");
		html(res, "pages/login", view("title", "Sign in", "returnTo", safeReturn(req.getParameter("return"), "/account"), "beaconPage", "login"));
	}

	@PostMapping("/login")
	void login(HttpServletRequest req, HttpServletResponse res) throws IOException {
		String name = null == req.getParameter("name") ? "" : req.getParameter("name").trim();
		if (name.length() > 40)
			name = name.substring(0, 40);
		String returnTo = safeReturn(req.getParameter("return"), "/account");
		fc(res, "0");
		if (name.isEmpty()) {
			html(res, 400, "pages/login", view("title", "Sign in", "returnTo", returnTo, "error", "Any name will do, but it cannot be empty.", "beaconPage", "login"));
			return;
		}
		newSession(res, name);
		redirect(res, 303, returnTo);
	}

	@PostMapping("/logout")
	void logout(HttpServletRequest req, HttpServletResponse res) {
		String id = sessionId(req);
		if (null != id)
			sessions.remove(id);
		fc(res, "0");
		res.addHeader("Set-Cookie", ResponseCookie.from(SESSION_COOKIE, "").path("/").maxAge(0).build().toString());
		redirect(res, 303, "/");
	}

	@GetMapping("/account")
	void account(HttpServletRequest req, HttpServletResponse res) throws IOException {
		Session s = session(req);
		fc(res, "0");
		if (null == s) {
			redirect(res, 302, "/login?return=" + URLEncoder.encode("/account", StandardCharsets.UTF_8));
			return;
		}
		List<Map<String, Object>> orders;
		synchronized (s) {
			orders = List.copyOf(s.orders);
		}
		html(res, "pages/account", view("title", "Account", "name", s.name, "hasOrders", !orders.isEmpty(), "orders", orders, "beaconPage", "account"));
	}

	// ---- cart (§5) ---------------------------------------------------------------------------

	@GetMapping("/cart")
	void cart(HttpServletRequest req, HttpServletResponse res) throws IOException {
		Session s = session(req);
		Map<Integer, Integer> lines = new LinkedHashMap<>();
		if (null != s)
			synchronized (s) {
				lines.putAll(s.cart);
			}
		Map<Integer, Catalogue.Product> found = lines.isEmpty() ? Map.of() : catalogue.queryById(lines.keySet());
		List<Map<String, Object>> items = new ArrayList<>();
		long total = 0;
		for (Map.Entry<Integer, Integer> line : lines.entrySet()) {
			Catalogue.Product p = found.get(line.getKey());
			if (null == p)
				continue;
			long lineCents = cents(p.price()) * line.getValue();
			total += lineCents;
			items.add(view("id", p.id, "name", p.name, "qty", line.getValue(), "price", p.price(), "lineTotal", money(lineCents)));
		}
		fc(res, "0");
		html(res, "pages/cart", view("title", "Cart", "empty", items.isEmpty(), "items", items, "total", money(total), "beaconPage", "cart"));
	}

	@PostMapping("/cart/add")
	void cartAdd(HttpServletRequest req, HttpServletResponse res) throws IOException {
		int id = id(req.getParameter("id"));
		fc(res, "0");
		if (null == catalogue.peek(id)) {
			text(res, 400, "no such product\n");
			return;
		}
		Session s = session(req);
		if (null == s)
			s = newSession(res, "guest"); // a visitor who adds to the cart gets a session: the demo's "guest checkout"
		synchronized (s) {
			s.cart.merge(id, 1, Integer::sum);
		}
		redirect(res, 303, safeReturn(req.getParameter("return"), "/cart"));
	}

	@GetMapping("/checkout")
	void checkoutPage(HttpServletResponse res) {
		fc(res, "0");
		redirect(res, 303, "/cart");
	}

	@PostMapping("/checkout")
	void checkout(HttpServletRequest req, HttpServletResponse res) throws IOException {
		Session s = session(req);
		fc(res, "0");
		Map<Integer, Integer> lines = new LinkedHashMap<>();
		if (null != s)
			synchronized (s) {
				lines.putAll(s.cart);
			}
		if (lines.isEmpty()) {
			redirect(res, 303, "/cart");
			return;
		}
		Map<Integer, Catalogue.Product> found = catalogue.queryById(lines.keySet());
		long total = 0;
		int count = 0;
		for (Map.Entry<Integer, Integer> line : lines.entrySet()) {
			total += cents(found.get(line.getKey()).price()) * line.getValue();
			count += line.getValue();
		}
		Map<String, Object> order;
		synchronized (s) {
			order = view("number", 1000 + s.orders.size() + 1, "items", count, "total", money(total));
			s.orders.add(order);
			s.cart.clear();
		}
		Map<String, Object> v = new LinkedHashMap<>(order);
		v.putAll(view("title", "Thank you", "beaconPage", "checkout"));
		html(res, "pages/checkout", v);
	}

	// ---- origin-driven invalidation (§8) -----------------------------------------------------

	@PostMapping("/admin/price")
	void price(HttpServletRequest req, HttpServletResponse res) throws IOException {
		Map<String, Object> body = new LinkedHashMap<>();
		if (null != req.getContentType() && req.getContentType().startsWith("application/json"))
			body.putAll(json.readValue(req.getInputStream(), Map.class));
		else
			req.getParameterMap().forEach((k, v) -> body.put(k, v[0]));
		int id = id(null == body.get("id") ? null : String.valueOf(body.get("id")));
		String raw = null == body.get("price") ? "" : String.valueOf(body.get("price"));
		fc(res, "0");
		Catalogue.Product p = catalogue.peek(id);
		if (null == p || !PRICE.matcher(raw).matches()) {
			jsonBody(res, 400, Map.of("error", "expected id (an existing product) and price (e.g. 19.99)"));
			return;
		}
		catalogue.query(List.of(id));
		p.price = money(cents(raw));
		String tag = "product-" + id;

		// One GET per edge. In an app of your own, frontcache-agent's FrontCacheAgent (or
		// FrontCacheAgentCluster for several edges) makes this call; it is spelled out here so the
		// answer can say what each edge replied, as SPEC.md asks every language to.
		List<Map<String, Object>> edges = settings.edgeUrls().parallelStream().map(edge -> {
			Map<String, Object> r = new LinkedHashMap<>();
			r.put("url", edge);
			try {
				HttpResponse<Void> answer = http.send(HttpRequest.newBuilder(URI.create(edge + "/frontcache-io?action=invalidate&filter=" + URLEncoder.encode(tag, StandardCharsets.UTF_8)))
						.header("Authorization", "Bearer " + settings.apiKey())
						.timeout(Duration.ofSeconds(5))
						.build(), HttpResponse.BodyHandlers.discarding());
				r.put("ok", answer.statusCode() >= 200 && answer.statusCode() < 300);
				r.put("status", answer.statusCode());
			} catch (Exception e) {
				r.put("ok", false);
				r.put("error", String.valueOf(e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
			}
			return r;
		}).toList();
		jsonBody(res, 200, view("id", id, "price", p.price(), "tag", tag, "edges", edges));
	}

	// ---- the rest ----------------------------------------------------------------------------

	@GetMapping("/robots.txt")
	void robots(HttpServletResponse res) throws IOException {
		fc(res, "1d");
		text(res, 200, "User-agent: *\nDisallow: /no-crawl/\n");
	}

	private static final Map<String, String> TYPES = Map.of(
			"css", "text/css; charset=utf-8", "js", "text/javascript; charset=utf-8", "svg", "image/svg+xml",
			"png", "image/png", "ico", "image/x-icon", "txt", "text/plain; charset=utf-8");

	@GetMapping("/static/**")
	void staticFile(HttpServletRequest req, HttpServletResponse res) throws IOException {
		Path dir = settings.root().resolve("static");
		Path file = dir.resolve(req.getRequestURI().substring("/static/".length())).normalize();
		if (!file.startsWith(dir) || !Files.isRegularFile(file)) {
			stats.request("* (not found)"); // counted twice, as the reference counts it: a static request, then not found
			notFound(res);
			return;
		}
		String name = file.getFileName().toString();
		fc(res, "30d");
		res.setContentType(TYPES.getOrDefault(name.substring(name.lastIndexOf('.') + 1), "application/octet-stream"));
		res.getOutputStream().write(Files.readAllBytes(file));
	}

	/**
	 * Anything no route matches - including a known path with another method, and the honeypot's
	 * /no-crawl/, which a guard rule answers at the edge - is the not-found page.
	 */
	@ControllerAdvice
	static class NotFound {

		private final ShopController shop;
		private final Stats stats;

		NotFound(ShopController shop, Stats stats) {
			this.shop = shop;
			this.stats = stats;
		}

		@ExceptionHandler({ NoHandlerFoundException.class, NoResourceFoundException.class, HttpRequestMethodNotSupportedException.class })
		void notFound(HttpServletResponse res) throws IOException {
			stats.request("* (not found)");
			shop.notFound(res);
		}
	}
}
