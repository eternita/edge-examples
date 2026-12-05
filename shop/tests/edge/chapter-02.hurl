# Chapter 2 - A personalised page that is mostly cached.
#
# A signed-in shopper with a cart sees "Hi, Sam" and "Cart (1)" on a page whose every other
# fragment is shared with every visitor. The number: per page view, the origin renders the two
# personal fragments and nothing else.

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

# -- a guest warms the page (a customer's request never writes the cache: bots.conf, no-store)
GET {{edge}}/
HTTP 200

POST {{edge}}/login
[Form]
name: Sam
return: /
HTTP 303
[Asserts]
header "Location" endsWith "/"
cookie "shop_session" exists

POST {{edge}}/cart/add
[Form]
id: 25
return: /
HTTP 303

POST {{origin}}/origin/stats/reset
HTTP 200

# -- the page view
GET {{edge}}/
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"
body contains "Hi, Sam"
body contains "Cart (1)"

# -- the number: two personal fragments, nothing else (the async beacon aside)
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /fragments/greeting']" == 1
jsonpath "$.requests['GET /fragments/cart-badge']" == 1
jsonpath "$.requests['GET /']" not exists
jsonpath "$.requests['GET /fragments/header']" not exists
jsonpath "$.requests['GET /fragments/product-card']" not exists
jsonpath "$.queries" == 0

POST {{edge}}/logout
HTTP 303
