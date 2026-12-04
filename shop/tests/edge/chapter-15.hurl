# Chapter 15 - Things that claim to be a browser.
#
# A browser sends Sec-Fetch-Mode on every page; a script that copies a browser's User-Agent mostly
# does not. bots.conf declares a visitor type for that, 'impostor' (like bot), and two rules that
# assign it. The edge counts them (the rules' Hits), and impostor-limit (guard-rules.conf) gives one
# address 20 pages a minute. Real browsers, and clients that say what they are, are not touched.
#
# Each request arrives through the CDN with its own address in X-Forwarded-For (chapter 13). The
# classification is shown from an address of its own, so a limit spent by an earlier run - or by
# the simulator's impostor - never hides it.

GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

# -- Chrome's User-Agent, without the Sec-Fetch-* headers: an impostor, served the bot profile
GET {{cdn}}/p/7
X-Forwarded-For: 203.0.113.161
User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36
Accept-Language: en-US,en;q=0.9
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "\"impostor-no-fetch\" \"impostor\""
header "x-frontcache-trace-request.0" contains " bot "

# -- the same User-Agent with what a browser sends: a guest
GET {{cdn}}/p/7
X-Forwarded-For: 203.0.113.162
User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36
Accept-Language: en-US,en;q=0.9
Sec-Fetch-Mode: navigate
Sec-Fetch-Dest: document
Sec-Fetch-Site: none
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "\"guest\""

# -- a client that says what it is (curl, a library, a crawler) is whatever the rest of bots.conf says
GET {{cdn}}/p/7
X-Forwarded-For: 203.0.113.163
User-Agent: curl/8.11.1
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "\"guest\""

# -- the number: the rule's Hits, on the console's Bot Config screen
GET {{edge}}/frontcache-io?action=get-bots
Authorization: Bearer {{api_key}}
HTTP 200
[Asserts]
jsonpath "$.botRules[?(@.name=='impostor-no-fetch')].hits" >= 1
jsonpath "$.visitorTypes[?(@.name=='impostor')].base" == "bot"

# -- the impostor of the simulator, until refused: 20 pages a minute
GET {{cdn}}/p/7
X-Forwarded-For: 203.0.113.16
User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36
Accept-Language: en-US,en;q=0.9
[Options]
retry: 25
retry-interval: 0
HTTP 429
[Asserts]
header "Retry-After" exists

# -- a real browser at the same address is served: the limit is for impostors
GET {{cdn}}/p/7
X-Forwarded-For: 203.0.113.16
User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36
Accept-Language: en-US,en;q=0.9
Sec-Fetch-Mode: navigate
HTTP 200
