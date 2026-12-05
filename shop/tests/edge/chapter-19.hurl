# Chapter 19 - The console.
#
# The console is a separate process that reads the edge through its management API: the realtime
# page polls /edges-status.json, the cache and guard screens call get-cached-keys and get-guard-rules,
# and the config screens save through set-config, which writes the file on the edge and applies it at
# once. This file makes the same calls, and changes a rule live the way the Guard rules screen does:
# it closes the checkout with one more rule, sees it refused, and puts the file back as it was.
#
# set-config writes conf/guard-rules.conf - the bind-mounted frontcache/conf/guard-rules.conf - and
# keeps the old one beside it as guard-rules.conf.backup-<time> (git ignores those). The file is put
# back from what was read, so a rule you have changed yourself survives the run; a checkout-closed rule
# that a failed run left behind is dropped from what was read, so it does not survive.

# -- the console's Edges status: the edge, online, and what it holds
GET {{console}}/edges-status.json
Accept: application/json
HTTP 200
[Asserts]
jsonpath "$[0].name" == "edge"
jsonpath "$[0].onlineStatus" == "ONLINE"
jsonpath "$[0].available" == true
jsonpath "$[0].cachedAmount" isInteger

# -- the cache screen: a page just viewed is among the cached keys
GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

GET {{edge}}/p/12
HTTP 200

GET {{edge}}/frontcache-io?action=get-cached-keys
Authorization: Bearer {{api_key}}
HTTP 200
[Asserts]
body contains "/p/12\n"
body contains "/fragments/header\n"

# -- the guard screen lists every rule, with its Hits
GET {{console}}/guard-rules
HTTP 200
[Asserts]
body contains "search-flood"
body contains "account-gate"

# -- read the rules as the Guard rules screen does
GET {{edge}}/frontcache-io?action=get-guard-config
Authorization: Bearer {{api_key}}
HTTP 200
[Captures]
rules: jsonpath "$.guardConfig" replaceRegex /checkout-closed [^\n]*\n?/ ""

# -- save them with one rule more: written, applied, and no restart. (The console also sends baseHash,
# the SHA-256 of what it read, and the edge refuses the save if the file changed in between; Hurl
# cannot hash a captured value, so this file saves without it, and the edge says so in a warning.)
POST {{edge}}/frontcache-io
Authorization: Bearer {{api_key}}
[Form]
action: set-config
file: guard-rules
content: {{rules}}checkout-closed | uri~^/checkout | reject:503 Checkout is closed for a minute\n
HTTP 200
[Asserts]
jsonpath "$.applied" == true
jsonpath "$.validationErrors" count == 0

# -- the very next request meets it
GET {{edge}}/checkout
HTTP 503
[Asserts]
body contains "Checkout is closed for a minute"

GET {{edge}}/frontcache-io?action=get-guard-rules
Authorization: Bearer {{api_key}}
HTTP 200
[Asserts]
jsonpath "$.guardRules[?(@.name=='checkout-closed')].hits" == 1

# -- and the file goes back as it was, the same way
POST {{edge}}/frontcache-io
Authorization: Bearer {{api_key}}
[Form]
action: set-config
file: guard-rules
content: {{rules}}
HTTP 200
[Asserts]
jsonpath "$.applied" == true

# -- the checkout answers again (a redirect to the cart, for a visitor with nothing in it)
GET {{edge}}/checkout
HTTP 303
