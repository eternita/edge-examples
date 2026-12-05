# The lab (lab/README.md): each panel's button does what its chapter's test checks. The lab adds no
# behaviour of its own - it makes the chapters' requests - so this file asserts the chapters' numbers
# through its API, the way the page shows them.
#
# Needs the lab profile up:
#   docker compose --profile lab up -d --wait
#   docker compose --profile lab --profile tests run --rm tests --test lab/lab.hurl

# -- the page
GET {{lab}}/
HTTP 200
[Asserts]
body contains "<title>Edge Supply lab</title>"

# -- a clean start: the origin healthy, the cache empty, the counters zeroed, signed out - the three
# commands of every chapter, as the Numbers panel's buttons send them
POST {{lab}}/api/chaos
{"mode": "ok"}
HTTP 200

POST {{lab}}/api/cache/empty
HTTP 200

POST {{lab}}/api/stats/reset
HTTP 200
[Asserts]
jsonpath "$.requests" isEmpty

POST {{lab}}/api/session
{"signedIn": false}
HTTP 200

# ---- Request (chapters 1-4, 12, 15) ------------------------------------------------------------

# chapter 1: from the origin once, then from the cache
POST {{lab}}/api/request
{"path": "/p/5", "as": "browser"}
HTTP 200
[Asserts]
jsonpath "$.status" == 200
jsonpath "$.trace[0].position" == "0"
jsonpath "$.trace[0].source" == "dynamic"
jsonpath "$.shows.heading" == "Ridge Chisel"

POST {{lab}}/api/request
{"path": "/p/5", "as": "browser"}
HTTP 200
[Asserts]
jsonpath "$.trace[0].source" == "from-cache"
jsonpath "$.trace[?(@.url=='/fragments/header')].source" == "from-cache"
jsonpath "$.trace[?(@.url=='/fragments/greeting')].source" == "dynamic"
jsonpath "$.shows.promo" == true
jsonpath "$.shows.specs" == false

# chapter 3: Googlebot reads the same entry, and only its page has the spec table
POST {{lab}}/api/request
{"path": "/p/5", "as": "googlebot"}
HTTP 200
[Asserts]
jsonpath "$.trace[0].source" == "from-cache"
jsonpath "$.trace[0].client" == "bot"
jsonpath "$.shows.specs" == true

# chapter 15: Chrome's User-Agent without Sec-Fetch-Mode is an impostor, served the bot profile
POST {{lab}}/api/request
{"path": "/p/5", "as": "impostor"}
HTTP 200
[Asserts]
jsonpath "$.request.sent['User-Agent']" contains "Chrome/"
jsonpath "$.request.sent['Sec-Fetch-Mode']" not exists
jsonpath "$.trace[0].client" == "bot"
jsonpath "$.trace[0].extra" contains "impostor"

# chapter 12: signed out, /account is the edge's redirect, and the origin never sees it
POST {{lab}}/api/request
{"path": "/account", "as": "browser"}
HTTP 200
[Asserts]
jsonpath "$.status" == 302
jsonpath "$.trace" isEmpty
jsonpath "$.headers[?(@[0]=='location')][1]" contains "/login?return=/account"

# chapters 2 and 4: signed in, the page greets the shopper and drops the promo
POST {{lab}}/api/session
{"signedIn": true, "name": "Sam"}
HTTP 200
[Asserts]
jsonpath "$.session.name" == "Sam"

POST {{lab}}/api/request
{"path": "/p/5", "as": "browser"}
HTTP 200
[Asserts]
jsonpath "$.request.sent.Cookie" startsWith "shop_session="
jsonpath "$.trace[0].source" == "from-cache"
jsonpath "$.shows.greeting" contains "Hi, Sam"
jsonpath "$.shows.promo" == false

POST {{lab}}/api/session
{"signedIn": false}
HTTP 200
[Asserts]
jsonpath "$.session" == null

# ---- Invalidate (chapter 5) ---------------------------------------------------------------------
# One price change: the product's page and its card come back fresh, the grid and the home page from
# the cache with the new price, the neighbour untouched.
POST {{lab}}/api/price
{"id": 1, "price": "21.50"}
HTTP 200
[Asserts]
jsonpath "$.change.status" == 200
jsonpath "$.change.answer.tag" == "product-1"
jsonpath "$.change.answer.edges[0].ok" == true
jsonpath "$.pages[0].path" == "/p/1"
jsonpath "$.pages[0].trace[0].source" == "dynamic"
jsonpath "$.pages[0].showsPrice" == true
jsonpath "$.pages[1].path" == "/c/tools"
jsonpath "$.pages[1].trace[0].source" == "from-cache"
jsonpath "$.pages[1].trace[?(@.url=='/fragments/product-card?id=1')].source" == "dynamic"
jsonpath "$.pages[1].showsPrice" == true
jsonpath "$.pages[2].path" == "/"
jsonpath "$.pages[2].trace[0].source" == "from-cache"
jsonpath "$.pages[2].showsPrice" == true
jsonpath "$.pages[3].trace[0].source" == "from-cache"
jsonpath "$.pages[3].hasProduct" == false

# the list price, as data/products.json has it
POST {{lab}}/api/price
{"id": 1}
HTTP 200
[Asserts]
jsonpath "$.price" == "88.19"

# ---- Origin (chapters 6, 9) ----------------------------------------------------------------------
# A cached page keeps working while the origin fails; a page that is not cached gets its fallback.
POST {{lab}}/api/cache/empty
HTTP 200

POST {{lab}}/api/request
{"path": "/p/3", "as": "browser"}
HTTP 200
[Asserts]
jsonpath "$.status" == 200

POST {{lab}}/api/chaos
{"mode": "error"}
HTTP 200
[Asserts]
jsonpath "$.mode" == "error"

POST {{lab}}/api/request
{"path": "/p/3", "as": "browser"}
HTTP 200
[Asserts]
jsonpath "$.status" == 200
jsonpath "$.trace[0].source" == "from-cache"
jsonpath "$.shows.heading" == "Ridge Screwdriver Set"

POST {{lab}}/api/request
{"path": "/", "as": "browser"}
HTTP 200
[Asserts]
jsonpath "$.status" == 503
jsonpath "$.body" contains "We will be right back"

POST {{lab}}/api/chaos
{"mode": "slow", "ms": 2000, "path": "/fragments/stock"}
HTTP 200
[Asserts]
jsonpath "$.mode" == "slow"
jsonpath "$.ms" == 2000
jsonpath "$.path" == "/fragments/stock"

POST {{lab}}/api/chaos
{"mode": "ok"}
HTTP 200

POST {{lab}}/api/chaos
{"mode": "sideways"}
HTTP 400

# ---- Actors (chapters 11-18) ----------------------------------------------------------------------
# chapter 13: the search flood, started by its button, is refused by search-flood until it is stopped
POST {{lab}}/api/actors/search-flood
{"running": true}
HTTP 200

GET {{lab}}/api/state
[Options]
retry: 20
retry-interval: 1000
HTTP 200
[Asserts]
jsonpath "$.actors['search-flood'].running" == true
jsonpath "$.actors['search-flood'].counts['429']" > 0

# an actor runs once: a second start changes nothing
POST {{lab}}/api/actors/search-flood
{"running": true}
HTTP 200

POST {{lab}}/api/actors/search-flood
{"running": false}
HTTP 200
[Asserts]
jsonpath "$.running" == false
jsonpath "$.last.summary" contains "search-flood  203.0.113.13"

POST {{lab}}/api/actors/nobody
{"running": true}
HTTP 404

# ---- Numbers (every chapter) ---------------------------------------------------------------------
GET {{lab}}/api/state
HTTP 200
[Asserts]
jsonpath "$.origin.requests['GET /p/{id}']" >= 1
jsonpath "$.origin.chaos.mode" == "ok"
jsonpath "$.edge.cacheReads.hit" > 0
jsonpath "$.edge.visitors.bot" > 0
jsonpath "$.edge.guard['search-flood'].rejected" > 0
jsonpath "$.edge.guard['account-gate'].redirected" > 0
