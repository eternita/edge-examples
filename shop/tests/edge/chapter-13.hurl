# Chapter 13 - One loud client.
#
# Search is never cached and costs the origin almost a second, so one client asking for it over and
# over is a load on the origin no cache absorbs. search-flood (guard-rules.conf) lets one address ten
# searches a minute and refuses the rest with a 429 at the edge.
#
# "One address" is the address the edge believes. {{cdn}} arrives from the CDN's range, which
# front-cache.client-ip.trusted-proxies names, so the edge reads the visitor's address from the
# X-Forwarded-For the CDN writes, and the flood and a shopper are two clients. {{edge}} arrives from
# the compose network, which no setting trusts: the edge ignores the header and counts the caller's
# own address, and the flood and every shopper behind it are one client - which is what an empty
# trusted-proxies does to every site behind a proxy. The flood comes first; the shopper pays for it.
#
# Each flood sends until it is refused (retry), so a run that starts mid-window, or right after
# another run, still ends where the chapter says.

POST {{origin}}/origin/stats/reset
HTTP 200

# -- through the CDN: the flood, from its own address, until refused
GET {{cdn}}/search?q=ridge
X-Forwarded-For: 203.0.113.13
[Options]
retry: 30
retry-interval: 0
HTTP 429
[Asserts]
header "Retry-After" exists
header "Cache-Control" contains "no-store"
body contains "Too many searches"

# -- a shopper searching at the same moment, from another address, is served
GET {{cdn}}/search?q=tent
X-Forwarded-For: 198.51.100.7
HTTP 200
[Asserts]
body contains "Summit Tent"

# -- the number: of the flood, at most ten searches reached the origin
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /search']" >= 1
jsonpath "$.requests['GET /search']" <= 11

# -- the same two, from a caller the edge does not trust: the header is ignored...
GET {{edge}}/search?q=ridge
X-Forwarded-For: 203.0.113.13
[Options]
retry: 30
retry-interval: 0
HTTP 429

# -- ...so the shopper shares the flood's counter, and is refused with it
GET {{edge}}/search?q=tent
X-Forwarded-For: 198.51.100.7
HTTP 429
[Asserts]
body contains "Too many searches"
