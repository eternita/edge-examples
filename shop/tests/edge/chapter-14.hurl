# Chapter 14 - Credential stuffing.
#
# A stuffer posts one sign-in after another from one address. login-flood (guard-rules.conf) counts
# only POSTs to /login: ten a minute per address, then a 429 at the edge, held three seconds before
# it is sent (chapter 23: a script that waits for each answer gets one guess per hold). The sign-in
# form itself, and everyone else signing in, are untouched. The stuffer arrives through the CDN, which
# writes its address in X-Forwarded-For (chapter 13).

POST {{origin}}/origin/stats/reset
HTTP 200

# -- the stuffer, until refused (a run that starts mid-window still ends here)
POST {{cdn}}/login
X-Forwarded-For: 203.0.113.14
[Form]
name: admin
password: hunter2
[Options]
retry: 20
retry-interval: 0
HTTP 429
[Asserts]
header "Retry-After" exists
body contains "Slow down"
duration >= 2900

# -- only POSTs feed the counter: the form still loads for the same address
GET {{cdn}}/login
X-Forwarded-For: 203.0.113.14
HTTP 200

# -- and a customer from another address signs in
POST {{cdn}}/login
X-Forwarded-For: 198.51.100.8
[Form]
name: Sam
return: /account
HTTP 303

# -- the number: the customer's sign-in, and at most ten of the stuffer's, reached the origin
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['POST /login']" >= 1
jsonpath "$.requests['POST /login']" <= 11
