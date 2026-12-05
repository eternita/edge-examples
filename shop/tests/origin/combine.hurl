# Include combining (SPEC.md §7, include-combining.md §4-§5): one request, one query, parts in
# order, each echoing the query string it answers.

POST {{origin}}/origin/stats/reset
HTTP 200

# Members out of id order, and one that does not exist.
GET {{origin}}/fragments/product-card
[Query]
fc-combine: 1
fc-parts: 3
fc-part-0: id=30
fc-part-1: id=9999
fc-part-2: id=4
HTTP 200
[Asserts]
header "x-frontcache-combine" == "1"
header "Content-Type" contains "application/json"
jsonpath "$.v" == 1
jsonpath "$.parts" count == 3
jsonpath "$.parts[0].q" == "id=30"
jsonpath "$.parts[0].status" == 200
jsonpath "$.parts[0].body" contains "href=\"/p/30\""
jsonpath "$.parts[0].headers['x-frontcache-component-maxage'][0]" == "1h"
jsonpath "$.parts[0].headers['x-frontcache-component-tags'][0]" == "product-30"
jsonpath "$.parts[1].q" == "id=9999"
jsonpath "$.parts[1].status" == 404
jsonpath "$.parts[2].q" == "id=4"
jsonpath "$.parts[2].body" contains "href=\"/p/4\""
jsonpath "$.parts[2].headers['x-frontcache-component-tags'][0]" == "product-4"

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.queries" == 1
jsonpath "$.combine.batches" == 1
jsonpath "$.combine.parts" == 3
jsonpath "$.requests['GET /fragments/product-card']" == 1

# A member missing from the request is the edge's bug, not a part to guess at.
GET {{origin}}/fragments/product-card
[Query]
fc-combine: 1
fc-parts: 2
fc-part-0: id=1
HTTP 400
