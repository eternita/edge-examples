# Chapter 18 - Hand off to a challenge.
#
# impostor-limit (guard-rules.conf, chapter 15) does not refuse outright: its action is
#   challenge pow else reject:429 Too Many Requests
# - send the visitor to a challenge they can pass (a person behind a proxy that strips Sec-Fetch-*
# would), and refuse only when no challenge can be issued. A challenge is served by a plugin on the
# node, and signed with front-cache.visitor.cookie-secret. This node has neither, so the 'else'
# answers, and the rule says so in the edge's error log when it loads. A challenge nobody can pass is
# never issued.

GET {{edge}}/frontcache-io?action=get-guard-rules
Authorization: Bearer {{api_key}}
HTTP 200
[Asserts]
jsonpath "$.guardRules[?(@.name=='impostor-limit')].action" == "challenge pow else reject:429"

# -- the impostor over its limit: the else action - a 429, not a redirect to a challenge page
GET {{cdn}}/p/9
X-Forwarded-For: 203.0.113.16
User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36
Accept-Language: en-US,en;q=0.9
[Options]
retry: 40
retry-interval: 0
HTTP 429
[Asserts]
header "Location" not exists
header "Retry-After" exists
body contains "Too Many Requests"

# -- /fc-x/ is where a challenge page would be served. It belongs to the edge's plugins, never to the
# origin, and with no plugin here nothing answers under it
POST {{origin}}/origin/stats/reset
HTTP 200

GET {{edge}}/fc-x/pow/?p=pow&return=/p/9
HTTP 404

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['* (not found)']" not exists
