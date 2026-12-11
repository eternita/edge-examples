# Chapter 23 - Flash sale.
#
# A sale opens on Camping: the merchant marks a product down from the office, the crowd arrives at the
# category page, and the loud clients come with it. The edge serves the crowd from its cache, with the
# new price in it, and the rules of chapters 13-17 keep doing their jobs at the same time. Two hold a
# client instead of refusing it faster: the stuffer's refusal waits, and a crawler waits for its turn.
#
# The simulator plays the whole sale (`traffic sale`: every actor, 40 shoppers, a merchant marking all 24
# products down); this file plays one product of it, so it can count. Everyone arrives from the CDN's
# range ({{cdn}}) with an address of their own: the shopper 198.51.100.23, the office 192.168.10.5, and
# the flood and the stuffer the simulator's own addresses for them.

# -- the list price, in case a run that failed half-way left the sale price behind; and an empty cache
POST {{cdn}}/admin/price
X-Forwarded-For: 192.168.10.5
[Form]
id: 25
price: 188.79
HTTP 200

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

# -- the category page before the sale, as a shopper sees it: the list price
GET {{cdn}}/c/camping
X-Forwarded-For: 198.51.100.23
Sec-Fetch-Mode: navigate
Accept-Language: en-US
HTTP 200
[Asserts]
body contains "Ridge Tent"
body contains "$188.79"

# -- a shopper cannot change a price: /admin/ only from the office (chapter 17)
POST {{cdn}}/admin/price
X-Forwarded-For: 198.51.100.23
[Form]
id: 25
price: 1.00
HTTP 403

# -- the sale opens: the office marks the Ridge Tent down 20%, and the origin invalidates its tag
POST {{cdn}}/admin/price
X-Forwarded-For: 192.168.10.5
[Form]
id: 25
price: 151.03
HTTP 200
[Asserts]
jsonpath "$.edges[0].ok" == true

POST {{origin}}/origin/stats/reset
HTTP 200

# -- the crowd: twenty views of the sale page, every one with the sale price
GET {{cdn}}/c/camping
X-Forwarded-For: 198.51.100.23
Sec-Fetch-Mode: navigate
Accept-Language: en-US
[Options]
repeat: 20
HTTP 200
[Asserts]
body contains "$151.03"

# -- the number: the page itself is never re-rendered (a category page has no price of its own to go
# stale), and of its 24 cards only the marked-down one is, once
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /c/{category}']" not exists
jsonpath "$.requests['GET /fragments/product-card']" == 1
jsonpath "$.queries" == 1

# -- meanwhile, the loud ones are refused as before: the search flood (chapter 13)...
GET {{cdn}}/search?q=tent
X-Forwarded-For: 203.0.113.13
[Options]
retry: 30
retry-interval: 0
HTTP 429

# -- ...and the credential stuffer (chapter 14), whose refusal is held three seconds before it is sent
# (login-flood's delay:3s): a script that waits for each answer gets one guess per hold
POST {{cdn}}/login
X-Forwarded-For: 203.0.113.14
[Form]
name: sale-stuffer
password: hunter2
[Options]
retry: 30
retry-interval: 0
HTTP 429
[Asserts]
duration >= 2900

# -- while the shopper, from their own address, still searches
GET {{cdn}}/search?q=tent
X-Forwarded-For: 198.51.100.23
Sec-Fetch-Mode: navigate
Accept-Language: en-US
HTTP 200

# -- a crawler is paced, not refused (crawl-pace): ten pages ahead of two a second at once, and after
# that each one held for its turn, half a second apart - every one of them served. A crawler of its
# own address, so no other file's requests have used its turns. A pace holds only a client ahead of
# its schedule: the first few past the burst may find their turn nearly due (the burst itself took
# time), so the hold is asserted once the crawler is well past it - about 500 ms, less its own round
# trip. One page throughout, cached after the first: a miss's render would spend the next one's turn.
GET {{cdn}}/p/25
User-Agent: Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)
X-Forwarded-For: 192.0.2.23
[Options]
repeat: 16
HTTP 200

GET {{cdn}}/p/25
User-Agent: Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)
X-Forwarded-For: 192.0.2.23
[Options]
repeat: 2
HTTP 200
[Asserts]
duration >= 250
body contains "<h1>"

# -- the sale is over: the list price comes back, the same way
POST {{cdn}}/admin/price
X-Forwarded-For: 192.168.10.5
[Form]
id: 25
price: 188.79
HTTP 200
