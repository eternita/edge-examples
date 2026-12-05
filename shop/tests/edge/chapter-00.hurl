# Chapter 0 - Start.
#
# `docker compose up -d --wait` brought up three containers. Each answers where the tutorial says
# it does: the store through the edge, the same store straight from the origin, and the console.

# -- the edge: the store, with the edge's own headers on it
GET {{edge}}/
HTTP 200
[Asserts]
header "x-frontcache-id" exists
header "x-frontcache-trace-request.0" contains "toplevel"
body contains "<title>Home · Edge Supply</title>"
body contains "class=\"site-header\""
body not contains "<fc:include"

# -- the origin: the same page, with its includes still unresolved - that is the edge's job
GET {{origin}}/
HTTP 200
[Asserts]
header "x-frontcache-id" not exists
body contains "<fc:include url=\"/fragments/header\"/>"

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.lang" isString
jsonpath "$.chaos.mode" == "ok"

# -- the console
GET {{console}}/
[Options]
location: true
HTTP 200
