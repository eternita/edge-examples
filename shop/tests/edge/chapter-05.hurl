# Chapter 5 - Invalidation by tag.
#
# Product 1 is on its own page, in the Tools grid and on the home page. Every fragment showing it
# is tagged product-1, so one price change at the origin - which calls the edge's invalidate for
# that tag - refreshes all three at once and touches nothing else.

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

POST {{edge}}/admin/price
[Form]
id: 1
price: 21.50
HTTP 200

# -- warm the three pages, and a neighbour
GET {{edge}}/p/1
HTTP 200
[Asserts]
body contains "$21.50"

GET {{edge}}/c/tools
HTTP 200

GET {{edge}}/
HTTP 200

GET {{edge}}/p/2
HTTP 200

GET {{edge}}/p/1
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"

# -- the price change: one call
POST {{edge}}/admin/price
[Form]
id: 1
price: 22.75
HTTP 200
[Asserts]
jsonpath "$.tag" == "product-1"
jsonpath "$.edges[0].ok" == true

POST {{origin}}/origin/stats/reset
HTTP 200

# -- all three show it
GET {{edge}}/p/1
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel dynamic"
body contains "$22.75"

GET {{edge}}/c/tools
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"
body contains "$22.75"

GET {{edge}}/
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"
body contains "$22.75"

# -- and the neighbour was not touched
GET {{edge}}/p/2
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"

# -- the number: one page and one card re-rendered; the grid and home page came from the cache
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /p/{id}']" == 1
jsonpath "$.requests['GET /fragments/product-card']" == 1
jsonpath "$.requests['GET /c/{category}']" not exists
jsonpath "$.requests['GET /']" not exists

# -- put the price back as data/products.json has it
POST {{edge}}/admin/price
[Form]
id: 1
price: 88.19
HTTP 200
