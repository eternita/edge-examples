# Chapter 8 - Async includes.
#
# Every page ends with <fc:include url="/fragments/beacon?page=..." call="async"/>. The edge calls
# it on every view, cached or not, and waits for nothing: the origin counts every page view, and
# no page is slower for it.

# -- a clean start: the origin healthy (a failed run may have left chaos on), the cache empty
POST {{origin}}/origin/chaos
{"mode": "ok"}
HTTP 200

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

POST {{origin}}/origin/stats/reset
HTTP 200

GET {{edge}}/
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel dynamic"

# -- a view from the cache still reaches the origin's counter...
GET {{edge}}/
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"
body not contains "fc:include"

GET {{origin}}/origin/stats
[Options]
retry: 10
retry-interval: 200
HTTP 200
[Asserts]
jsonpath "$.beacons" == 2
jsonpath "$.requests['GET /']" == 1

# -- ...and the page does not wait for it: a beacon that takes 3 s costs the page nothing
POST {{origin}}/origin/chaos
{"mode": "slow", "ms": 3000, "path": "/fragments/beacon"}
HTTP 200

GET {{edge}}/
HTTP 200
[Asserts]
duration < 1000

GET {{origin}}/origin/stats
[Options]
retry: 10
retry-interval: 200
HTTP 200
[Asserts]
jsonpath "$.requests['GET /fragments/beacon']" == 3

POST {{origin}}/origin/chaos
{"mode": "ok"}
HTTP 200
