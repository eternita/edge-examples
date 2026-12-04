# /origin/stats and /origin/chaos (SPEC.md §6): the numbers every chapter ends on, and the switch
# the resilience chapter flips.

POST {{origin}}/origin/stats/reset
HTTP 200
[Asserts]
jsonpath "$.queries" == 0
jsonpath "$.beacons" == 0

GET {{origin}}/p/3
HTTP 200

GET {{origin}}/p/4
HTTP 200

GET {{origin}}/fragments/beacon?page=product-3
HTTP 200

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.lang" isString
jsonpath "$.since" isIsoDate
jsonpath "$.requests['GET /p/{id}']" == 2
jsonpath "$.queries" == 2
jsonpath "$.beacons" == 1
jsonpath "$.combine.batches" == 0
jsonpath "$.chaos.mode" == "ok"
jsonpath "$.chaos.path" == "/"

POST {{origin}}/origin/chaos
{"mode": "slow", "ms": 300}
HTTP 200
[Asserts]
jsonpath "$.mode" == "slow"
jsonpath "$.ms" == 300

GET {{origin}}/fragments/header
HTTP 200
[Asserts]
duration >= 300

POST {{origin}}/origin/chaos
{"mode": "error"}
HTTP 200

GET {{origin}}/fragments/header
HTTP 500

# The instrumentation and the health check are never subject to chaos.
GET {{origin}}/health
HTTP 200

POST {{origin}}/origin/chaos
{"mode": "sideways"}
HTTP 400

# `path` limits chaos to the routes under a prefix: one slow fragment, the rest of the page as usual.
POST {{origin}}/origin/chaos
{"mode": "error", "path": "/fragments/stock"}
HTTP 200
[Asserts]
jsonpath "$.mode" == "error"
jsonpath "$.path" == "/fragments/stock"

GET {{origin}}/fragments/stock?id=7
HTTP 500

GET {{origin}}/fragments/header
HTTP 200

POST {{origin}}/origin/chaos
{"mode": "error", "path": "fragments"}
HTTP 400

POST {{origin}}/origin/chaos
{"mode": "ok"}
HTTP 200
[Asserts]
jsonpath "$.mode" == "ok"
jsonpath "$.path" == "/"

GET {{origin}}/fragments/header
HTTP 200
