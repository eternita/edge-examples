# Chapter 9 - When the origin fails.
#
# The origin answers every request with a 500, then stops answering at all. A page in the cache
# keeps being served, with its two personal fragments taken from fallback files. A page that is not
# in the cache gets its fallback: the home page a page of its own, anything else a one-line default.
# After 50 failures the circuit breaker opens and the edge stops asking. When the origin is back,
# the breaker lets one request through after 5 seconds and closes.

# -- a clean start: the origin healthy (a failed run may have left chaos on), the cache empty
POST {{origin}}/origin/chaos
{"mode": "ok"}
HTTP 200

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

# Re-reading resilience.properties resets every circuit breaker and its rolling window, so this
# chapter counts from zero even right after another run of it.
GET {{edge}}/frontcache-io?action=reload-resilience
Authorization: Bearer {{api_key}}
HTTP 200

# -- a visitor caches one product page
GET {{edge}}/p/3
HTTP 200

POST {{origin}}/origin/chaos
{"mode": "error"}
HTTP 200

POST {{origin}}/origin/stats/reset
HTTP 200

# -- the cached page still works; only the personal fragments come from fallbacks.conf
GET {{edge}}/p/3
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"
header "x-frontcache-trace-request.1.1" contains "error sync dynamic"
body contains "<h1>Ridge Screwdriver Set</h1>"
body contains "<span class=\"greeting\"><a href=\"/login\">Sign in</a></span>"
body contains "<a class=\"cart-badge\" href=\"/cart\">Cart</a>"

# -- the home page is not cached: the fallback page, built around the cached header
GET {{edge}}/
HTTP 503
[Asserts]
header "Cache-Control" contains "no-store"
body contains "We will be right back"
body contains "class=\"site-header\""

# -- a page with no fallback of its own gets the default
GET {{edge}}/c/lighting
HTTP 503
[Asserts]
body contains "Default Fallback for"

# -- 80 visitors ask for a page the origin cannot render
GET {{edge}}/c/tools
[Options]
repeat: 80
HTTP 503

# -- the number: the origin saw fewer than 50 of them (39 in this file). The breaker opens after 50
# calls of which half failed (resilience.properties), and it counts every failed origin call of a
# cache miss - the pages above and their beacons included. Then it opened, and the edge stopped asking.
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /c/{category}']" >= 30
jsonpath "$.requests['GET /c/{category}']" < 50

# -- the origin goes down altogether: the cached page does not notice
POST {{origin}}/origin/chaos
{"mode": "down"}
HTTP 200

GET {{edge}}/p/3
HTTP 200
[Asserts]
body contains "<h1>Ridge Screwdriver Set</h1>"

# -- recovery: once the breaker's 5 s are up, one request goes through, succeeds and closes it
POST {{origin}}/origin/chaos
{"mode": "ok"}
HTTP 200

GET {{edge}}/c/tools
[Options]
retry: 15
retry-interval: 1000
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "success toplevel dynamic"

GET {{edge}}/
HTTP 200
[Asserts]
body contains "Supplies for the edge of the map"
