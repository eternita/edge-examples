# Chapter 6 - Serve stale while revalidating.
#
# The stock line on a product page lives 10 seconds and says `refresh: soft`. When it expires, the
# edge keeps serving the old line and sends ONE request to the origin for a new one, in the
# background. Here the origin takes 3 seconds to answer it, and no visitor waits for that.

# -- a clean start: the origin healthy (a failed run may have left chaos on), the cache empty
POST {{origin}}/origin/chaos
{"mode": "ok"}
HTTP 200

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

POST {{origin}}/origin/stats/reset
HTTP 200

# -- a visitor caches the page and its stock line
GET {{edge}}/p/7
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel dynamic"
body contains "In stock (13)"

# -- the origin gets slow, but only for the stock line
POST {{origin}}/origin/chaos
{"mode": "slow", "ms": 3000, "path": "/fragments/stock"}
HTTP 200

# -- 10 s later the stock line has expired. The visitor gets the old one, at cache speed.
GET {{edge}}/p/7
[Options]
delay: 10500
HTTP 200
[Asserts]
duration < 1000
header "x-frontcache-trace-request.0" contains "toplevel from-cache"
body contains "In stock (13)"

# -- so do the next five, while the refresh is still running
GET {{edge}}/p/7
[Options]
repeat: 5
HTTP 200
[Asserts]
duration < 1000

# -- the number: 7 page views, 2 stock renders - the first one, and ONE refresh
GET {{origin}}/origin/stats
[Options]
retry: 10
retry-interval: 200
HTTP 200
[Asserts]
jsonpath "$.requests['GET /fragments/stock']" == 2
jsonpath "$.requests['GET /p/{id}']" == 1

# -- once the refresh is back (3 s), the cache holds a fresh line and the origin is left alone
POST {{origin}}/origin/chaos
{"mode": "ok"}
HTTP 200

GET {{edge}}/p/7
[Options]
delay: 3500
HTTP 200
[Asserts]
duration < 1000
body contains "In stock (13)"

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /fragments/stock']" == 2
