// Edge Supply - the Go origin, a port of ../node/server.js (the reference implementation of
// ../../SPEC.md).
//
// Everything a reader would recognise from their own app lives here: routing, the session and
// cart, and the response headers that tell Frontcache what to cache. The markup is in
// ../../templates and the catalogue in ../../data, shared with every other origin language, so
// this file holds only what is per language. Section numbers (§) are SPEC.md's.
//
// Standard library only, plus github.com/cbroglie/mustache for the templates: net/http's
// ServeMux with Go 1.22 method-and-wildcard patterns does the routing.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"mime"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/cbroglie/mustache"
)

// ---- configuration (§2) ---------------------------------------------------------------------
const (
	lang          = "go"
	sessionCookie = "shop_session"
	searchDelay   = 800 * time.Millisecond
)

var (
	root     = envOr("SHOP_ROOT", filepath.Join("..", ".."))
	port     = envOr("PORT", "8000")
	delay    = time.Duration(envInt("ORIGIN_DELAY_MS", 150)) * time.Millisecond
	edgeURLs = splitList(envOr("EDGE_URLS", "http://edge:9080"))
	fcAPIKey = envOr("FC_API_KEY", "CHANGE_ME")
	combine  = strings.ToLower(envOr("COMBINE", "on")) != "off"
)

// ---- templates and data (§3) ----------------------------------------------------------------
type category struct {
	Slug  string `json:"slug"`
	Name  string `json:"name"`
	Color string `json:"color"`
}

type product struct {
	ID       int               `json:"id"`
	Category string            `json:"category"`
	Name     string            `json:"name"`
	Price    string            `json:"price"`
	Stock    int               `json:"stock"`
	Color    string            `json:"color"`
	Specs    map[string]string `json:"specs"`
}

type view = map[string]any

var (
	pages, fragments map[string]*mustache.Template
	categories       []category
	categoryViews    []view               // the categories as the templates see them
	catalogue        []product            // file order; names and categories never change
	products         = map[int]*product{} // by id; a price changed by /admin/price lives here (§8)
)

// mustache.js's default escaping, so the HTML is byte for byte Node's. cbroglie's default is
// html/template's, which leaves / ` = alone and writes " as &#34;.
var escapeHTML = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;",
	"'", "&#39;", "/", "&#x2F;", "`", "&#x60;", "=", "&#x3D;").Replace

// {{> name}} alone on its line (the line goes, its indent is kept), or inside a line.
var partialTag = regexp.MustCompile(`(?m)^([ \t]*)\{\{>\s*([^\s}]+)\s*\}\}[ \t]*(?:\r?\n|$)|\{\{>\s*([^\s}]+)\s*\}\}`)
var lineStart = regexp.MustCompile(`(?m)^(.+)$`)

// Partials are inlined when the templates load, because cbroglie parses a partial at render time
// with its default escaper rather than the template's: {{name}} in product-image would differ.
func inlinePartials(src string, partials map[string]string, depth int) string {
	if depth > 10 {
		return src
	}
	return partialTag.ReplaceAllStringFunc(src, func(tag string) string {
		m := partialTag.FindStringSubmatch(tag)
		if m[2] == "" {
			return inlinePartials(partials[m[3]], partials, depth+1)
		}
		body := inlinePartials(partials[m[2]], partials, depth+1)
		if m[1] != "" {
			body = lineStart.ReplaceAllString(body, m[1]+"$1")
		}
		return body
	})
}

func readTemplates(dir string) map[string]string {
	files, _ := filepath.Glob(filepath.Join(root, "templates", dir, "*.mustache"))
	if len(files) == 0 {
		log.Fatalf("no templates in %s (SHOP_ROOT=%s)", dir, root)
	}
	out := map[string]string{}
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			log.Fatal(err)
		}
		out[strings.TrimSuffix(filepath.Base(f), ".mustache")] = string(b)
	}
	return out
}

func loadTemplates(dir string, partials map[string]string) map[string]*mustache.Template {
	out := map[string]*mustache.Template{}
	for name, src := range readTemplates(dir) {
		t, err := mustache.ParseString(inlinePartials(src, partials, 0))
		if err != nil {
			log.Fatalf("templates/%s/%s: %v", dir, name, err)
		}
		t.Escape(escapeHTML)
		out[name] = t
	}
	return out
}

func loadCatalogue() {
	b, err := os.ReadFile(filepath.Join(root, "data", "products.json"))
	if err != nil {
		log.Fatal(err)
	}
	var data struct {
		Categories []category `json:"categories"`
		Products   []product  `json:"products"`
	}
	if err := json.Unmarshal(b, &data); err != nil {
		log.Fatal(err)
	}
	categories, catalogue = data.Categories, data.Products
	for _, c := range categories {
		categoryViews = append(categoryViews, view{"slug": c.Slug, "name": c.Name, "color": c.Color})
	}
	for _, p := range catalogue {
		products[p.ID] = &p
	}
}

// ---- shared state ---------------------------------------------------------------------------
// Sessions, prices, counters and chaos are shared by every request. One mutex guards them all,
// held only for the bookkeeping and never across a sleep or a call to an edge, so a slow request
// never holds up another (net/http serves each connection on its own goroutine).
var mu sync.Mutex

type cartLine struct{ id, qty int }
type order struct {
	number, items int
	total         string
}
type session struct {
	name   string
	cart   []cartLine // in the order first added
	orders []order
}

var sessions = map[string]*session{}

// ---- instrumentation (§6) -------------------------------------------------------------------
type counters struct {
	Lang     string         `json:"lang"`
	Since    string         `json:"since"`
	Requests map[string]int `json:"requests"`
	Queries  int            `json:"queries"`
	Combine  struct {
		Batches int `json:"batches"`
		Parts   int `json:"parts"`
	} `json:"combine"`
	Beacons int `json:"beacons"`
}

type chaosState struct {
	Mode string  `json:"mode"`
	MS   float64 `json:"ms"`
	Path string  `json:"path"`
}

var (
	stats counters
	chaos = chaosState{Mode: "ok", Path: "/"}
)

func resetStats() {
	stats = counters{Lang: lang, Since: time.Now().UTC().Format("2006-01-02T15:04:05.000Z"), Requests: map[string]int{}}
}

func count(key string) {
	mu.Lock()
	stats.Requests[key]++
	mu.Unlock()
}

// One "database query": what makes an origin render cost something on a laptop. Every route that
// reads the catalogue calls it exactly once, whatever the number of products it reads (§6.1).
func query(ids ...int) map[int]product {
	mu.Lock()
	stats.Queries++
	mu.Unlock()
	time.Sleep(delay)
	mu.Lock()
	defer mu.Unlock()
	out := map[int]product{}
	for _, id := range ids {
		if p, ok := products[id]; ok {
			out[id] = *p
		}
	}
	return out
}

// ---- helpers --------------------------------------------------------------------------------
func rendered() string { return time.Now().UTC().Format("15:04:05.000") + " by " + lang }

// Money is computed in cents and printed with two decimals.
func cents(price string) int {
	f, _ := strconv.ParseFloat(price, 64)
	return int(math.Round(f * 100))
}
func money(c int) string { return fmt.Sprintf("%d.%02d", c/100, c%100) }

func initials(name string) string {
	var out []rune
	for _, w := range strings.Fields(name) {
		out = append(out, []rune(w)[0])
	}
	return strings.ToUpper(string(out[:min(2, len(out))]))
}

func categoryName(slug string) string {
	for _, c := range categories {
		if c.Slug == slug {
			return c.Name
		}
	}
	return ""
}

func productView(p product) view {
	return view{"id": p.ID, "name": p.Name, "price": p.Price, "color": p.Color, "initials": initials(p.Name), "category": p.Category}
}

func idViews(ids []int) []view {
	out := make([]view, len(ids))
	for i, id := range ids {
		out[i] = view{"id": id}
	}
	return out
}

// An id that is not a plain integer is simply no product (0 is none).
func atoi(s string) int {
	n, _ := strconv.Atoi(s)
	return n
}

func truncate(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

// The cache contract (§4): what the edge may do with this response.
func fc(w http.ResponseWriter, maxage, tags, refresh string) {
	h := w.Header()
	h.Set("x-frontcache-component-maxage", maxage)
	if tags != "" {
		h.Set("x-frontcache-component-tags", tags)
	}
	if refresh != "" {
		h.Set("x-frontcache-component-refresh", refresh)
	}
}

func render(t *mustache.Template, v view) string {
	s, err := t.Render(v)
	if err != nil {
		panic(err) // a template bug; net/http logs it and drops the connection
	}
	return s
}

func send(w http.ResponseWriter, status int, contentType, body string) {
	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}

func text(w http.ResponseWriter, status int, body string) {
	send(w, status, "text/plain; charset=utf-8", body)
}

// JSON as JSON.stringify writes it: no HTML escaping (the combine envelope carries HTML).
func jsonOut(w http.ResponseWriter, status int, v any) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	send(w, status, "application/json; charset=utf-8", strings.TrimSuffix(b.String(), "\n"))
}

func html(w http.ResponseWriter, status int, t *mustache.Template, v view) {
	full := view{"rendered": rendered(), "combine": combine}
	for k, x := range v {
		full[k] = x
	}
	send(w, status, "text/html; charset=utf-8", render(t, full))
}

func notFound(w http.ResponseWriter) {
	fc(w, "0", "", "")
	html(w, http.StatusNotFound, pages["not-found"], view{"title": "Not found", "beaconPage": "not-found"})
}

func noSuchProduct(w http.ResponseWriter) {
	fc(w, "0", "", "")
	text(w, http.StatusNotFound, "no such product\n")
}

// A relative path on this site, or the fallback - never a redirect to somewhere else.
func safeReturn(v, fallback string) string {
	if strings.HasPrefix(v, "/") && !strings.HasPrefix(v, "//") && !strings.HasPrefix(v, `/\`) {
		return v
	}
	return fallback
}

// Form fields from either body: an HTML form, or JSON (for /admin/price and /origin/chaos).
// A JSON number arrives as its text, so "price": 19.5 and price=19.5 are the same request.
func fields(r *http.Request) func(string) (string, bool) {
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if mt != "application/json" {
		_ = r.ParseForm()
		return func(k string) (string, bool) {
			v, ok := r.PostForm[k]
			if !ok {
				return "", false
			}
			return v[0], true
		}
	}
	var body map[string]any
	_ = json.NewDecoder(r.Body).Decode(&body)
	return func(k string) (string, bool) {
		switch v := body[k].(type) {
		case string:
			return v, true
		case float64:
			return strconv.FormatFloat(v, 'f', -1, 64), true
		}
		return "", false
	}
}

// ---- sessions (§5): in memory, any name, no password ----------------------------------------
func sessionOf(r *http.Request) *session {
	c, err := r.Cookie(sessionCookie)
	if err != nil {
		return nil
	}
	mu.Lock()
	defer mu.Unlock()
	return sessions[c.Value]
}

func newSession(w http.ResponseWriter, name string) *session {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	id := hex.EncodeToString(b)
	s := &session{name: name}
	mu.Lock()
	sessions[id] = s
	mu.Unlock()
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: id, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode})
	return s
}

// ---- the app --------------------------------------------------------------------------------
var mux = http.NewServeMux()

// Count every request by its route (§6.1), and apply chaos (§6.2) to everything under chaos.path
// but the instrumentation itself and the health check.
func route(pattern, name string, h http.HandlerFunc) {
	method, _, _ := strings.Cut(pattern, " ")
	key := method + " " + name
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		count(key)
		if chaosHit(w, r) {
			return
		}
		h(w, r)
	})
}

func chaosHit(w http.ResponseWriter, r *http.Request) bool {
	mu.Lock()
	c := chaos
	mu.Unlock()
	if !strings.HasPrefix(r.URL.Path, c.Path) {
		return false
	}
	switch c.Mode {
	case "slow":
		time.Sleep(time.Duration(c.MS * float64(time.Millisecond))) // this goroutine only
	case "error":
		text(w, http.StatusInternalServerError, "chaos: error\n")
		return true
	case "down":
		// Close the TCP connection without writing a byte of HTTP: what a crashed origin looks
		// like to the edge (curl: "Empty reply from server"), not a 500 and not an empty 200.
		if conn, _, err := http.NewResponseController(w).Hijack(); err == nil {
			conn.Close()
		}
		return true
	}
	return false
}

func routes() {
	// -- pages ("GET /" alone would match every path: {$} pins it to the root)
	route("GET /{$}", "/", func(w http.ResponseWriter, r *http.Request) {
		var featured []int
		for _, c := range categories {
			n := 0
			for _, p := range catalogue {
				if p.Category == c.Slug && n < 2 {
					featured, n = append(featured, p.ID), n+1
				}
			}
		}
		query(featured...)
		fc(w, "10m", "home", "")
		html(w, 200, pages["home"], view{"title": "Home", "beaconPage": "home", "featured": idViews(featured), "categories": categoryViews})
	})

	route("GET /c/{category}", "/c/{category}", func(w http.ResponseWriter, r *http.Request) {
		slug := r.PathValue("category")
		name := categoryName(slug)
		if name == "" {
			notFound(w)
			return
		}
		var ids []int
		for _, p := range catalogue {
			if p.Category == slug {
				ids = append(ids, p.ID)
			}
		}
		query(ids...)
		fc(w, "bot:1d, guest:10m", "category-"+slug, "")
		html(w, 200, pages["category"], view{"title": name, "name": name, "count": len(ids), "products": idViews(ids), "beaconPage": "category-" + slug})
	})

	route("GET /p/{id}", "/p/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := atoi(r.PathValue("id"))
		p, ok := query(id)[id] // an unknown id costs a query too, as it would in a database
		if !ok || strconv.Itoa(id) != r.PathValue("id") {
			notFound(w)
			return
		}
		fc(w, "bot:30d, guest:1h", fmt.Sprintf("product-%d", p.ID), "soft")
		v := productView(p)
		v["title"], v["categoryName"], v["beaconPage"] = p.Name, categoryName(p.Category), fmt.Sprintf("product-%d", p.ID)
		html(w, 200, pages["product"], v)
	})

	route("GET /search", "/search", func(w http.ResponseWriter, r *http.Request) {
		q := truncate(strings.TrimSpace(r.URL.Query().Get("q")), 100)
		time.Sleep(searchDelay) // the slow full-text search: one query, 800 ms
		mu.Lock()
		stats.Queries++
		mu.Unlock()
		var results []int
		if needle := strings.ToLower(q); needle != "" {
			for _, p := range catalogue {
				if strings.Contains(strings.ToLower(p.Name), needle) && len(results) < 24 {
					results = append(results, p.ID)
				}
			}
		}
		fc(w, "0", "", "")
		html(w, 200, pages["search"], view{"title": "Search", "q": q, "hasQuery": q != "", "count": len(results), "results": idViews(results), "beaconPage": "search"})
	})

	// -- fragments
	route("GET /fragments/header", "/fragments/header", func(w http.ResponseWriter, r *http.Request) {
		fc(w, "1d", "layout", "")
		html(w, 200, fragments["header"], view{"categories": categoryViews})
	})

	route("GET /fragments/greeting", "/fragments/greeting", func(w http.ResponseWriter, r *http.Request) {
		v := view{"signedIn": false}
		if s := sessionOf(r); s != nil {
			v["signedIn"], v["name"] = true, s.name
		}
		fc(w, "0", "", "")
		html(w, 200, fragments["greeting"], v)
	})

	route("GET /fragments/cart-badge", "/fragments/cart-badge", func(w http.ResponseWriter, r *http.Request) {
		n := 0
		if s := sessionOf(r); s != nil {
			mu.Lock()
			for _, l := range s.cart {
				n += l.qty
			}
			mu.Unlock()
		}
		fc(w, "0", "", "")
		html(w, 200, fragments["cart-badge"], view{"count": n})
	})

	route("GET /fragments/product-card", "/fragments/product-card", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Has("fc-combine") {
			combinedProductCards(w, r)
			return
		}
		id := atoi(r.URL.Query().Get("id"))
		p, ok := query(id)[id]
		if !ok {
			noSuchProduct(w)
			return
		}
		fc(w, "1h", fmt.Sprintf("product-%d", p.ID), "")
		html(w, 200, fragments["product-card"], productView(p))
	})

	route("GET /fragments/stock", "/fragments/stock", func(w http.ResponseWriter, r *http.Request) {
		id := atoi(r.URL.Query().Get("id"))
		p, ok := query(id)[id]
		if !ok {
			noSuchProduct(w)
			return
		}
		// soft: once the 10 s are up, the edge keeps serving the old line while ONE request refreshes it
		fc(w, "10s", fmt.Sprintf("stock-%d", p.ID), "soft")
		html(w, 200, fragments["stock"], view{"stock": p.Stock, "out": p.Stock == 0, "low": p.Stock > 0 && p.Stock <= 5, "plenty": p.Stock > 5})
	})

	route("GET /fragments/specs", "/fragments/specs", func(w http.ResponseWriter, r *http.Request) {
		id := atoi(r.URL.Query().Get("id"))
		p, ok := query(id)[id]
		if !ok {
			noSuchProduct(w)
			return
		}
		fc(w, "30d", fmt.Sprintf("product-%d", p.ID), "")
		v := view{"name": p.Name, "price": p.Price}
		for k, x := range p.Specs {
			v[k] = x
		}
		html(w, 200, fragments["specs"], v)
	})

	route("GET /fragments/promo", "/fragments/promo", func(w http.ResponseWriter, r *http.Request) {
		fc(w, "1d", "promo", "")
		html(w, 200, fragments["promo"], view{})
	})

	route("GET /fragments/beacon", "/fragments/beacon", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		stats.Beacons++
		mu.Unlock()
		fc(w, "0", "", "")
		text(w, 200, "")
	})

	// -- sign-in (§5)
	route("GET /login", "/login", func(w http.ResponseWriter, r *http.Request) {
		fc(w, "0", "", "")
		html(w, 200, pages["login"], view{"title": "Sign in", "returnTo": safeReturn(r.URL.Query().Get("return"), "/account"), "beaconPage": "login"})
	})

	route("POST /login", "/login", func(w http.ResponseWriter, r *http.Request) {
		name := truncate(strings.TrimSpace(r.PostFormValue("name")), 40)
		returnTo := safeReturn(r.PostFormValue("return"), "/account")
		fc(w, "0", "", "")
		if name == "" {
			html(w, 400, pages["login"], view{"title": "Sign in", "returnTo": returnTo, "error": "Any name will do, but it cannot be empty.", "beaconPage": "login"})
			return
		}
		newSession(w, name)
		http.Redirect(w, r, returnTo, http.StatusSeeOther)
	})

	route("POST /logout", "/logout", func(w http.ResponseWriter, r *http.Request) {
		if c, err := r.Cookie(sessionCookie); err == nil {
			mu.Lock()
			delete(sessions, c.Value)
			mu.Unlock()
		}
		fc(w, "0", "", "")
		http.SetCookie(w, &http.Cookie{Name: sessionCookie, Path: "/", Expires: time.Unix(0, 0)})
		http.Redirect(w, r, "/", http.StatusSeeOther)
	})

	route("GET /account", "/account", func(w http.ResponseWriter, r *http.Request) {
		s := sessionOf(r)
		fc(w, "0", "", "")
		if s == nil {
			http.Redirect(w, r, "/login?return=%2Faccount", http.StatusFound)
			return
		}
		mu.Lock()
		var orders []view
		for _, o := range s.orders {
			orders = append(orders, view{"number": o.number, "items": o.items, "total": o.total})
		}
		v := view{"title": "Account", "name": s.name, "hasOrders": len(orders) > 0, "orders": orders, "beaconPage": "account"}
		mu.Unlock()
		html(w, 200, pages["account"], v)
	})

	// -- cart (§5)
	route("GET /cart", "/cart", func(w http.ResponseWriter, r *http.Request) {
		var lines []cartLine
		if s := sessionOf(r); s != nil {
			mu.Lock()
			lines = append(lines, s.cart...)
			mu.Unlock()
		}
		var found map[int]product
		if len(lines) > 0 { // an empty cart reads nothing, so it costs no query
			ids := make([]int, len(lines))
			for i, l := range lines {
				ids[i] = l.id
			}
			found = query(ids...)
		}
		items, total := []view{}, 0
		for _, l := range lines {
			if p, ok := found[l.id]; ok {
				items = append(items, view{"id": l.id, "name": p.Name, "qty": l.qty, "price": p.Price, "lineTotal": money(cents(p.Price) * l.qty)})
				total += cents(p.Price) * l.qty
			}
		}
		fc(w, "0", "", "")
		html(w, 200, pages["cart"], view{"title": "Cart", "empty": len(items) == 0, "items": items, "total": money(total), "beaconPage": "cart"})
	})

	route("POST /cart/add", "/cart/add", func(w http.ResponseWriter, r *http.Request) {
		id := atoi(r.PostFormValue("id"))
		fc(w, "0", "", "")
		mu.Lock()
		_, exists := products[id]
		mu.Unlock()
		if !exists {
			text(w, 400, "no such product\n")
			return
		}
		s := sessionOf(r)
		if s == nil {
			s = newSession(w, "guest") // a visitor who adds to the cart gets a session: the demo's "guest checkout"
		}
		mu.Lock()
		added := false
		for i := range s.cart {
			if s.cart[i].id == id {
				s.cart[i].qty, added = s.cart[i].qty+1, true
			}
		}
		if !added {
			s.cart = append(s.cart, cartLine{id, 1})
		}
		mu.Unlock()
		http.Redirect(w, r, safeReturn(r.PostFormValue("return"), "/cart"), http.StatusSeeOther)
	})

	route("GET /checkout", "/checkout", func(w http.ResponseWriter, r *http.Request) {
		fc(w, "0", "", "")
		http.Redirect(w, r, "/cart", http.StatusSeeOther)
	})

	route("POST /checkout", "/checkout", func(w http.ResponseWriter, r *http.Request) {
		s := sessionOf(r)
		fc(w, "0", "", "")
		var ids []int
		if s != nil {
			mu.Lock()
			for _, l := range s.cart {
				ids = append(ids, l.id)
			}
			mu.Unlock()
		}
		if len(ids) == 0 {
			http.Redirect(w, r, "/cart", http.StatusSeeOther)
			return
		}
		query(ids...)
		mu.Lock()
		totalCents, n := 0, 0
		for _, l := range s.cart {
			totalCents += cents(products[l.id].Price) * l.qty
			n += l.qty
		}
		o := order{number: 1000 + len(s.orders) + 1, items: n, total: money(totalCents)}
		s.orders, s.cart = append(s.orders, o), nil
		mu.Unlock()
		html(w, 200, pages["checkout"], view{"title": "Thank you", "number": o.number, "items": o.items, "total": o.total, "beaconPage": "checkout"})
	})

	// -- origin-driven invalidation (§8)
	route("POST /admin/price", "/admin/price", adminPrice)

	// -- the rest
	route("GET /robots.txt", "/robots.txt", func(w http.ResponseWriter, r *http.Request) {
		fc(w, "1d", "", "")
		text(w, 200, "User-agent: *\nDisallow: /no-crawl/\n")
	})

	// Not through route(): static files are never subject to chaos, as in Node.
	mux.HandleFunc("GET /static/{file...}", serveStatic)

	// Instrumentation (§6): never counted, never subject to chaos, and never reachable through the
	// edge (a guard rule answers 404 there).
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { text(w, 200, "ok\n") })
	mux.HandleFunc("GET /origin/stats", originStats)
	mux.HandleFunc("POST /origin/stats/reset", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		resetStats()
		mu.Unlock()
		originStats(w, r)
	})
	mux.HandleFunc("GET /origin/chaos", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		jsonOut(w, 200, chaos)
	})
	mux.HandleFunc("POST /origin/chaos", setChaos)

	// Anything else - including the honeypot's /no-crawl/, which a guard rule answers at the edge.
	// Because "/" matches every method, a known path with the wrong method (POST /, GET
	// /admin/price) lands here too: the not-found page, never ServeMux's 405.
	mux.HandleFunc("/", countedNotFound)
}

func countedNotFound(w http.ResponseWriter, r *http.Request) {
	count("* (not found)")
	notFound(w)
}

// Static files: no Last-Modified and no ETag, so never a 304 (Node turns both off).
var staticTypes = map[string]string{".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml"}

func serveStatic(w http.ResponseWriter, r *http.Request) {
	count("GET /static/*")
	name := path.Clean("/" + r.PathValue("file"))
	f, err := os.Open(filepath.Join(root, "static", filepath.FromSlash(name)))
	if err != nil || strings.Contains(name, "/.") {
		countedNotFound(w, r) // Node counts a miss twice too: the static counter, then the 404
		return
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil || st.IsDir() {
		countedNotFound(w, r)
		return
	}
	ct, ok := staticTypes[path.Ext(name)]
	if !ok {
		ct = "application/octet-stream"
	}
	fc(w, "30d", "", "")
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "public, max-age=0")
	http.ServeContent(w, r, name, time.Time{}, f) // Range and HEAD; a zero time means no Last-Modified
}

// Include combining (§7; include-combining.md §4-§5): N cards, one origin request, ONE query.
// A loop over the single-card handler would pass for correct and defeat the feature.
type cardHeaders struct {
	ContentType []string `json:"Content-Type"`
	MaxAge      []string `json:"x-frontcache-component-maxage"`
	Tags        []string `json:"x-frontcache-component-tags"`
}

type combinedPart struct {
	Q       string `json:"q"`
	Status  int    `json:"status"`
	Headers any    `json:"headers"`
	Body    string `json:"body"`
}

func combinedProductCards(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	n, err := strconv.Atoi(q.Get("fc-parts"))
	if q.Get("fc-combine") != "1" || err != nil || n < 1 || n > 100 {
		text(w, 400, "bad combined request\n")
		return
	}
	qs, ids := make([]string, n), make([]int, n)
	for i := range n {
		key := fmt.Sprintf("fc-part-%d", i)
		if !q.Has(key) {
			text(w, 400, "missing "+key+"\n")
			return
		}
		qs[i] = q.Get(key)
		member, _ := url.ParseQuery(qs[i]) // the member's own query string, "id=7"
		ids[i] = atoi(member.Get("id"))
	}
	found := query(ids...)
	mu.Lock()
	stats.Combine.Batches++
	stats.Combine.Parts += n
	mu.Unlock()
	stamp := rendered()
	parts := make([]combinedPart, n)
	for i := range parts {
		p, ok := found[ids[i]]
		if !ok {
			parts[i] = combinedPart{Q: qs[i], Status: 404, Headers: struct{}{}}
			continue
		}
		v := productView(p)
		v["rendered"] = stamp
		parts[i] = combinedPart{Q: qs[i], Status: 200, Body: render(fragments["product-card"], v), Headers: cardHeaders{
			ContentType: []string{"text/html; charset=utf-8"},
			MaxAge:      []string{"1h"},
			Tags:        []string{fmt.Sprintf("product-%d", p.ID)},
		}}
	}
	w.Header().Set("x-frontcache-combine", "1") // the envelope itself carries no x-frontcache-component-*
	jsonOut(w, 200, struct {
		V     int            `json:"v"`
		Parts []combinedPart `json:"parts"`
	}{1, parts})
}

// Origin-driven invalidation (§8): change the price, then tell every edge to drop the tag.
var priceFormat = regexp.MustCompile(`^\d{1,6}(\.\d{1,2})?$`)

type edgeResult struct {
	URL    string `json:"url"`
	OK     bool   `json:"ok"`
	Status int    `json:"status,omitempty"`
	Error  string `json:"error,omitempty"`
}

func adminPrice(w http.ResponseWriter, r *http.Request) {
	field := fields(r)
	idText, _ := field("id")
	raw, _ := field("price")
	id := atoi(idText)
	fc(w, "0", "", "")
	mu.Lock()
	_, exists := products[id]
	mu.Unlock()
	if !exists || !priceFormat.MatchString(raw) {
		jsonOut(w, 400, map[string]string{"error": "expected id (an existing product) and price (e.g. 19.99)"})
		return
	}
	query(id)
	mu.Lock()
	products[id].Price = money(cents(raw))
	price := products[id].Price
	mu.Unlock()
	tag := fmt.Sprintf("product-%d", id)
	edges := make([]edgeResult, len(edgeURLs))
	var wg sync.WaitGroup
	for i, edge := range edgeURLs {
		wg.Go(func() { edges[i] = invalidate(edge, tag) })
	}
	wg.Wait()
	jsonOut(w, 200, struct {
		ID    int          `json:"id"`
		Price string       `json:"price"`
		Tag   string       `json:"tag"`
		Edges []edgeResult `json:"edges"`
	}{id, price, tag, edges})
}

// An edge that cannot be reached is reported, not fatal: the price did change.
func invalidate(edge, tag string) edgeResult {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, edge+"/frontcache-io?action=invalidate&filter="+tag, nil)
	if err != nil {
		return edgeResult{URL: edge, Error: err.Error()}
	}
	req.Header.Set("Authorization", "Bearer "+fcAPIKey)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return edgeResult{URL: edge, Error: err.Error()}
	}
	resp.Body.Close()
	return edgeResult{URL: edge, OK: resp.StatusCode >= 200 && resp.StatusCode < 300, Status: resp.StatusCode}
}

func originStats(w http.ResponseWriter, r *http.Request) {
	mu.Lock()
	defer mu.Unlock()
	jsonOut(w, 200, struct {
		counters
		Chaos chaosState `json:"chaos"`
	}{stats, chaos})
}

func setChaos(w http.ResponseWriter, r *http.Request) {
	field := fields(r)
	mode, _ := field("mode")
	if mode != "ok" && mode != "slow" && mode != "error" && mode != "down" {
		jsonOut(w, 400, map[string]string{"error": "mode is one of ok, slow, error, down"})
		return
	}
	prefix, ok := field("path")
	if !ok {
		prefix = "/"
	}
	if !strings.HasPrefix(prefix, "/") {
		jsonOut(w, 400, map[string]string{"error": "path is a prefix starting with /"})
		return
	}
	ms := 0.0
	if mode == "slow" {
		ms = 3000
		if v, ok := field("ms"); ok {
			if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0 && !math.IsInf(f, 0) {
				ms = f
			}
		}
	}
	mu.Lock()
	defer mu.Unlock()
	chaos = chaosState{Mode: mode, MS: ms, Path: prefix}
	jsonOut(w, 200, chaos)
}

// ---- configuration helpers and main ---------------------------------------------------------
func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func envInt(k string, def int) int {
	if v, err := strconv.Atoi(os.Getenv(k)); err == nil {
		return v
	}
	return def
}

func splitList(s string) []string {
	var out []string
	for _, x := range strings.Split(s, ",") {
		if x = strings.TrimSpace(x); x != "" {
			out = append(out, x)
		}
	}
	return out
}

// The image has no shell and no wget, so its HEALTHCHECK runs the binary: `origin healthcheck`.
func healthcheck() int {
	c := http.Client{Timeout: 2 * time.Second}
	resp, err := c.Get("http://127.0.0.1:" + port + "/health")
	if err != nil {
		return 1
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck())
	}
	loadCatalogue()
	partials := readTemplates("partials")
	pages, fragments = loadTemplates("pages", partials), loadTemplates("fragments", partials)
	resetStats()
	routes()

	srv := &http.Server{Addr: ":" + port, Handler: mux, ReadHeaderTimeout: time.Minute}
	go func() {
		if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()
	log.Printf("Edge Supply origin (%s) on :%s, ORIGIN_DELAY_MS=%d, COMBINE=%s, edges %s",
		lang, port, delay.Milliseconds(), map[bool]string{true: "on", false: "off"}[combine], strings.Join(edgeURLs, ", "))

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	<-ctx.Done()
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdown)
}
