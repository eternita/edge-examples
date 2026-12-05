# Chapter 1 - Nothing is cached until the origin says so.
#
# /cart says maxage 0, / says 10m. Ask the edge for each twice: the cart reaches the origin both
# times, the home page once. The number: origin renders, 2 against 1.

# -- a clean start: an empty edge cache and zeroed origin counters
GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

POST {{origin}}/origin/stats/reset
HTTP 200

# -- the cart: dynamic, twice
GET {{edge}}/cart
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel dynamic"

GET {{edge}}/cart
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel dynamic"

# -- the home page: from the origin once, then from the cache
GET {{edge}}/
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel dynamic"
header "x-frontcache-component-maxage" == "10m"

GET {{edge}}/
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"

# -- the number
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /cart']" == 2
jsonpath "$.requests['GET /']" == 1

# -- and the origin's instrumentation is never reachable through the edge
GET {{edge}}/origin/stats
HTTP 404
