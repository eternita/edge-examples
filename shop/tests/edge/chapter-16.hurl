# Chapter 16 - A honeypot.
#
# robots.txt forbids /no-crawl/, and every page's footer links there, hidden from people. A person
# never follows the link and a polite crawler is told not to, so whatever fetches it ignores both:
# a scraper following every link, or a scanner reading robots.txt for what it hides. The edge
# answers it itself (honeypot, guard-rules.conf, a 'trap'), and its log line names the address it
# resolved - the scraper's, from the CDN's X-Forwarded-For, never the CDN's own.

GET {{edge}}/frontcache-io?action=reload-guard-rules
Authorization: Bearer {{api_key}}
HTTP 200

POST {{origin}}/origin/stats/reset
HTTP 200

# -- the bait
GET {{edge}}/robots.txt
HTTP 200
[Asserts]
body contains "Disallow: /no-crawl/"

GET {{edge}}/
HTTP 200
[Asserts]
body contains "<a class=\"hp\" href=\"/no-crawl/\" rel=\"nofollow\""

# -- the scraper takes it, twice: refused at the edge, never cached
GET {{cdn}}/no-crawl/
X-Forwarded-For: 203.0.113.21
HTTP 404
[Asserts]
header "Cache-Control" contains "no-store"
body contains "Not Found"

GET {{cdn}}/no-crawl/archive?page=2
X-Forwarded-For: 203.0.113.21
HTTP 404

# -- the number: two Hits, and nothing reached the origin
GET {{edge}}/frontcache-io?action=get-guard-rules
Authorization: Bearer {{api_key}}
HTTP 200
[Asserts]
jsonpath "$.guardRules[?(@.name=='honeypot')].hits" == 2

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['* (not found)']" not exists
