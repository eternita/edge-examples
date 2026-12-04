# Chapter 12 - Logged-out visitors never reach /account.
#
# Without a session the origin answers /account with "sign in" and nothing else. The edge makes that
# decision itself (account-gate, guard-rules.conf) when the shop_session cookie is absent, so the
# origin renders /account only for a visitor who has one. The edge checks that the cookie is there,
# never what it says: a made-up value gets through, and the origin refuses it.

POST {{origin}}/origin/stats/reset
HTTP 200

# -- signed out: sent to the sign-in page, with the way back
GET {{edge}}/account
HTTP 302
[Asserts]
header "Location" contains "/login?return=/account"
header "Cache-Control" contains "no-store"

# -- a crawler too: it carries no session either
GET {{edge}}/account
User-Agent: Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)
HTTP 302

# -- the number: none of them reached the origin
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /account']" not exists

# -- presence only: a cookie the origin never issued passes the edge, and the origin says no
GET {{edge}}/account
Cookie: shop_session=made-up
HTTP 302
[Asserts]
header "Location" contains "/login?return=%2Faccount"

# -- signed in: the page
POST {{edge}}/login
[Form]
name: Robin
return: /account
HTTP 303

GET {{edge}}/account
HTTP 200
[Asserts]
body contains "Robin's account"

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['GET /account']" == 2
