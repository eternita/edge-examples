# Chapter 22 - Two edges.
#
# Needs the second edge of compose.cluster.yaml, which `up` alone does not start:
#   docker compose -f compose.yaml -f compose.cluster.yaml up -d --wait
#   docker compose -f compose.yaml -f compose.cluster.yaml --profile tests run --rm tests --test edge/chapter-22.hurl
#
# Two Frontcache nodes in front of one origin, with one config and nothing else in common: each has its
# own cache, its own logs and its own rate-limit counters. The origin's /admin/price invalidates both
# (EDGE_URLS), and the console reads both (FC_NODES). {{edge}} and {{edge2}} reach each one directly;
# {{cdn}} and {{cdn2}} reach each one from the CDN's range, which both trust.

# -- the console's Edges status: two edges, both online
GET {{console}}/edges-status.json
Accept: application/json
HTTP 200
[Asserts]
jsonpath "$" count == 2
jsonpath "$[?(@.name=='edge')].onlineStatus" == "ONLINE"
jsonpath "$[?(@.name=='edge-2')].onlineStatus" == "ONLINE"

# -- two caches: a page viewed at each edge is rendered once for each, and served from each one's own
# cache after that. x-frontcache-id says which node answered.
GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

GET {{edge2}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

POST {{origin}}/origin/stats/reset
HTTP 200

GET {{edge}}/p/9
HTTP 200
[Asserts]
header "x-frontcache-id" == "edge-supply-1"
header "x-frontcache-trace-request.0" contains "toplevel dynamic"

GET {{edge2}}/p/9
HTTP 200
[Asserts]
header "x-frontcache-id" == "edge-supply-2"
header "x-frontcache-trace-request.0" contains "toplevel dynamic"

GET {{edge}}/p/9
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"

GET {{edge2}}/p/9
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /p/{id}']" == 2

# -- one price change at the origin reaches both edges: /admin/price calls invalidate on each
POST {{origin}}/admin/price
[Form]
id: 9
price: 33.40
HTTP 200
[Asserts]
jsonpath "$.edges" count == 2
jsonpath "$.edges[0].ok" == true
jsonpath "$.edges[1].ok" == true

POST {{origin}}/origin/stats/reset
HTTP 200

GET {{edge}}/p/9
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel dynamic"
body contains "$33.40"

GET {{edge2}}/p/9
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel dynamic"
body contains "$33.40"

# -- the number: one call, two edges fresh, one render at each
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /p/{id}']" == 2
jsonpath "$.requests['POST /admin/price']" not exists

# -- a rate limit is per node: one visitor searching until the first edge refuses it...
GET {{cdn}}/search?q=lamp
X-Forwarded-For: 203.0.113.22
[Options]
retry: 30
retry-interval: 0
HTTP 429
[Asserts]
body contains "Too many searches"

# -- ...still has the second edge's ten. Behind a load balancer that spreads one client over N edges,
# rate:10/1m lets it 10 x N.
GET {{cdn2}}/search?q=lamp
X-Forwarded-For: 203.0.113.22
HTTP 200
[Asserts]
header "x-frontcache-id" == "edge-supply-2"
