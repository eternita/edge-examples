# Chapter 11 - Exemptions first, dry-run always.
#
# A scanner asks for the store by its address instead of its name. The edge redirects it to the
# name (ip-access, guard-rules.conf) and the origin never hears of it. The node's own callers - the
# health check, the console, the agents - ask by address too, and keep getting their answers. The blanket brake (ip-flood) is a dry run: it counts what it would refuse and
# refuses nothing.
#
# {{edge_ip}} is the edge's own address on the cdn network, which is what a scanner finds.

# -- a clean start: an empty cache, and the rules reloaded, which zeroes their Hits (rate counters
# survive it)
GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

GET {{edge}}/frontcache-io?action=reload-guard-rules
Authorization: Bearer {{api_key}}
HTTP 200

POST {{origin}}/origin/stats/reset
HTTP 200

# -- the scanner, five times by address: sent to the store's name, with no-store
GET {{edge_ip}}/p/1
[Options]
repeat: 5
HTTP 301
[Asserts]
header "Location" == "http://localhost:8080/"
header "Cache-Control" contains "no-store"

# -- the node's own callers ask by address too, and still get their answer. (The standalone server
# answers /frontcache-io, the dashboard stream and /fc-metrics outside the guard, so there the
# exemptions count no Hits. In an app running the filter they are what keeps these working.)
GET {{edge_ip}}/frontcache-io?action=get-cache-state
Authorization: Bearer {{api_key}}
HTTP 200

# -- the store by name is untouched
GET {{edge}}/p/1
HTTP 200

# -- the number: the rule's Hits. The origin rendered the page once, for the request by name.
GET {{edge}}/frontcache-io?action=get-guard-rules
Authorization: Bearer {{api_key}}
HTTP 200
[Asserts]
jsonpath "$.guardRules[?(@.name=='ip-access')].hits" == 5
jsonpath "$.guardRules[?(@.name=='ip-access')].dryRun" == false

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /p/{id}']" == 1

# -- dry-run: one client, 250 requests inside a few seconds. The brake (100 per 10 s) would have
# refused some of them; as a dry run it counts them and every one is served.
GET {{edge}}/robots.txt
[Options]
repeat: 250
HTTP 200

GET {{edge}}/frontcache-io?action=get-guard-rules
Authorization: Bearer {{api_key}}
HTTP 200
[Asserts]
jsonpath "$.guardRules[?(@.name=='ip-flood')].dryRun" == true
jsonpath "$.guardRules[?(@.name=='ip-flood')].hits" > 0
