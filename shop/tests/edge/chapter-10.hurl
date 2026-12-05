# Chapter 10 - What it buys.
#
# The tutorial runs a load generator (`docker compose --profile load run --rm load`) at the origin
# and at the edge. This is the part of it a test can hold still: 200 views of one product page
# through the edge cost the origin one page render and one stock line. Each view still costs it the
# two personal fragments and the beacon - cheap requests that run no query.

# -- a clean start: the origin healthy, the cache empty
POST {{origin}}/origin/chaos
{"mode": "ok"}
HTTP 200

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

POST {{origin}}/origin/stats/reset
HTTP 200

GET {{edge}}/p/5
[Options]
repeat: 200
HTTP 200

GET {{origin}}/origin/stats
[Options]
retry: 10
retry-interval: 200
HTTP 200
[Asserts]
jsonpath "$.requests['GET /p/{id}']" == 1
jsonpath "$.requests['GET /fragments/stock']" <= 2
jsonpath "$.requests['GET /fragments/greeting']" == 200
jsonpath "$.requests['GET /fragments/cart-badge']" == 200
jsonpath "$.beacons" == 200
jsonpath "$.queries" <= 3

# -- the same page from the origin: every view is a render and a query
POST {{origin}}/origin/stats/reset
HTTP 200

GET {{origin}}/p/5
[Options]
repeat: 10
HTTP 200

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /p/{id}']" == 10
jsonpath "$.queries" == 10
