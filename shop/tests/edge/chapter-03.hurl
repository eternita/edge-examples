# Chapter 3 - Bots get a different page.
#
# The product page says maxage "bot:30d, guest:1h", and its specification table is an
# <fc:include client="bot">. A browser and Googlebot read the same cache entry, each with its own
# TTL, and only Googlebot's page has the spec table and its JSON-LD - so only crawlers pay for it.

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

POST {{origin}}/origin/stats/reset
HTTP 200

# -- a browser: its User-Agent, and what a browser sends with it (without those, chapter 15 calls it
# an impostor)
GET {{edge}}/p/5
User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 Safari/605.1.15
Accept-Language: en-US,en;q=0.9
Sec-Fetch-Mode: navigate
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel dynamic"
header "x-frontcache-trace-request.0" contains " guest "
body not contains "class=\"specs\""

GET {{edge}}/p/5
User-Agent: Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"
header "x-frontcache-trace-request.0" contains " bot "
body contains "class=\"specs\""
body contains "application/ld+json"

GET {{edge}}/p/5
User-Agent: Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)
HTTP 200
[Asserts]
body contains "class=\"specs\""

# -- the number: one page render for both, one spec render for every bot
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /p/{id}']" == 1
jsonpath "$.requests['GET /fragments/specs']" == 1

# -- what the edge holds: one entry for the page, and the bots-only fragment
GET {{edge}}/frontcache-io?action=get-cached-keys
Authorization: Bearer {{api_key}}
HTTP 200
[Asserts]
body contains "/p/5"
body contains "/fragments/specs?id=5"
