# Chapter 7 - Include combining.
#
# A category page includes 24 product cards, each marked combine="true". When they all miss the
# cache, the edge asks the origin for all 24 in ONE request, and the origin answers it with ONE
# query. Each card is still cached on its own, with its own TTL and tag.

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

POST {{origin}}/origin/stats/reset
HTTP 200

# -- a cold category: 24 cards, one combined request
GET {{edge}}/c/camping
HTTP 200
[Asserts]
header "x-frontcache-trace-request.1.c0" contains "include-combined dynamic"
header "x-frontcache-trace-request.1.c0" contains "fc-parts=24"
body contains "href=\"/p/25\""
body contains "href=\"/p/48\""

# -- the number: 24 cards, 1 origin request, 1 query for them (and 1 for the page)
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /c/{category}']" == 1
jsonpath "$.requests['GET /fragments/product-card']" == 1
jsonpath "$.combine.batches" == 1
jsonpath "$.combine.parts" == 24
jsonpath "$.queries" == 2

# -- each card was cached on its own key
GET {{edge}}/frontcache-io?action=get-cached-keys
Authorization: Bearer {{api_key}}
HTTP 200
[Asserts]
body contains "/fragments/product-card?id=25"
body contains "/fragments/product-card?id=48"
body not contains "fc-combine"

# -- so a card that left the cache is fetched alone; the batch carries only what missed
GET {{edge}}/frontcache-io?action=invalidate&filter=product-26
Authorization: Bearer {{api_key}}
HTTP 200

GET {{edge}}/frontcache-io?action=invalidate&filter=product-27
Authorization: Bearer {{api_key}}
HTTP 200

GET {{edge}}/frontcache-io?action=invalidate&filter=category-camping
Authorization: Bearer {{api_key}}
HTTP 200

GET {{edge}}/c/camping
HTTP 200
[Asserts]
header "x-frontcache-trace-request.1.c0" contains "fc-parts=2&"

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.combine.batches" == 2
jsonpath "$.combine.parts" == 26
