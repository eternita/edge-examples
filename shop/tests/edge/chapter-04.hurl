# Chapter 4 - Visitor types.
#
# bots.conf declares '@type customer like guest' for a request carrying the shop_session cookie.
# The page's <fc:include url="/fragments/promo" client="!customer"/> then leaves the sign-up offer
# out for signed-in customers, from the same cached page.

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

GET {{edge}}/
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "\"guest\""
body contains "class=\"promo\""

POST {{edge}}/login
[Form]
name: Kim
return: /
HTTP 303

GET {{edge}}/
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"
header "x-frontcache-trace-request.0" contains "\"customer\""
body contains "Hi, Kim"
body not contains "class=\"promo\""

POST {{edge}}/logout
HTTP 303

GET {{edge}}/
HTTP 200
[Asserts]
body contains "class=\"promo\""
