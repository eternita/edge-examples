# Chapter 21 - A front door.
#
# Needs the tls profile (nginx terminating TLS on :8443), which `up` does not start:
#   docker compose --profile tls up -d --wait
#   docker compose --profile tls --profile tests run --rm tests --test edge/chapter-21.hurl
#
# {{front_door}} is nginx (nginx/default.conf), with the self-signed certificate it made on first start,
# so each request skips the certificate check. Each one sends the Host a browser on this laptop would:
# localhost:8443.

# -- a page through the door: TLS here, the edge behind it, its headers intact
GET {{edge}}/frontcache-io?action=invalidate&filter=*
Authorization: Bearer {{api_key}}
HTTP 200

GET {{front_door}}/p/18
Host: localhost:8443
[Options]
insecure: true
HTTP 200
[Asserts]
header "Server" contains "nginx"
header "x-frontcache-id" exists
header "x-frontcache-trace-request.0" contains "toplevel dynamic"

GET {{front_door}}/p/18
Host: localhost:8443
Accept-Encoding: gzip
[Options]
insecure: true
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel from-cache"
# the edge sends it plain, and the door compresses it for the visitor
header "Content-Encoding" == "gzip"

# -- a cold category page: 24 cards, a trace header for each, more than nginx's default 4k of headers
# (proxy_buffer_size in nginx/default.conf; without it, a 502)
GET {{front_door}}/c/lighting
Host: localhost:8443
[Options]
insecure: true
HTTP 200
[Asserts]
header "x-frontcache-trace-request.0" contains "toplevel"

# -- /static/ goes straight to the origin: no edge on the way, so no x-frontcache-* header
GET {{front_door}}/static/shop.css
Host: localhost:8443
[Options]
insecure: true
HTTP 200
[Asserts]
header "Content-Type" contains "text/css"
header "x-frontcache-id" not exists

# -- break it first: what the edge writes into the origin's redirect after a sign-in, told nothing about
# TLS. {{cdn}} arrives from the same range as nginx and sends the same Host, without a port. The edge
# rebuilds the Location from what it knows: the scheme it was reached on (http) and the port a visitor's
# browser uses for that scheme, front-cache.http-port (8080) - not the 9080 it listens on.
POST {{cdn}}/login
Host: localhost
[Form]
name: Front Door
return: /account
HTTP 303
[Asserts]
header "Location" == "http://localhost:8080/account"

# -- through the door the same sign-in lands back on the door: nginx rewrites that Location
# (proxy_redirect), and the session cookie comes with it
POST {{front_door}}/login
Host: localhost:8443
[Options]
insecure: true
[Form]
name: Front Door
return: /account
HTTP 303
[Asserts]
header "Location" == "https://localhost:8443/account"
cookie "shop_session" exists

GET {{front_door}}/account
Host: localhost:8443
[Options]
insecure: true
HTTP 200
[Asserts]
body contains "Front Door"

# -- why nginx rewrites it, rather than telling the edge with X-Forwarded-Proto: https. The edge would
# believe the header from this range, and write https and front-cache.https-port (8443) into the
# Location - but Frontcache 2.14.0 also takes it as the scheme of its own request to the origin, which
# speaks plain http here, so the request fails. 2.15.0 adds front-cache.origin-scheme: under its
# default, match, a header from a trusted proxy (this range) still picks https, so at the 2.15.0 bump
# set front-cache.origin-scheme=http in frontcache/conf/frontcache.properties - this request then
# succeeds: switch nginx/default.conf to X-Forwarded-Proto, drop its proxy_redirect, and assert the
# https://localhost:8443/account the edge then writes itself.
POST {{cdn}}/login
Host: localhost
X-Forwarded-Proto: https
[Form]
name: Front Door
return: /account
HTTP *
[Asserts]
status >= 500
header "x-frontcache-fallback-is-used" == "true"
