# The origin's cache contract (SPEC.md §4): every route's x-frontcache-component-* headers.
# Run against the origin's own port, :8000, never through the edge.

GET {{origin}}/
HTTP 200
[Asserts]
header "Content-Type" contains "text/html"
header "x-frontcache-component-maxage" == "10m"
header "x-frontcache-component-tags" == "home"
body contains "<fc:include url=\"/fragments/header\"/>"
body contains "<fc:include url=\"/fragments/promo\" client=\"!customer\"/>"
body contains "<fc:include url=\"/fragments/product-card?id=1\" combine=\"true\"/>"
body contains "<fc:include url=\"/fragments/beacon?page=home\" call=\"async\"/>"

GET {{origin}}/c/tools
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "bot:1d, guest:10m"
header "x-frontcache-component-tags" == "category-tools"
body contains "<fc:include url=\"/fragments/product-card?id=24\" combine=\"true\"/>"

GET {{origin}}/c/no-such-category
HTTP 404
[Asserts]
header "x-frontcache-component-maxage" == "0"

GET {{origin}}/p/1
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "bot:30d, guest:1h"
header "x-frontcache-component-tags" == "product-1"
header "x-frontcache-component-refresh" == "soft"
body contains "<fc:include url=\"/fragments/stock?id=1\"/>"
body contains "<fc:include url=\"/fragments/specs?id=1\" client=\"bot\"/>"
body contains "<fc:include url=\"/fragments/beacon?page=product-1\" call=\"async\"/>"

GET {{origin}}/p/9999
HTTP 404

GET {{origin}}/fragments/header
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "1d"
header "x-frontcache-component-tags" == "layout"
body contains "href=\"/c/camping\""

GET {{origin}}/fragments/greeting
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "0"
body contains "Sign in"

GET {{origin}}/fragments/cart-badge
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "0"
body contains "Cart (0)"

GET {{origin}}/fragments/product-card?id=7
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "1h"
header "x-frontcache-component-tags" == "product-7"
body contains "href=\"/p/7\""

GET {{origin}}/fragments/stock?id=7
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "10s"
header "x-frontcache-component-tags" == "stock-7"
header "x-frontcache-component-refresh" == "soft"
body contains "class=\"stock"

GET {{origin}}/fragments/specs?id=7
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "30d"
header "x-frontcache-component-tags" == "product-7"
body contains "application/ld+json"

GET {{origin}}/fragments/promo
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "1d"
header "x-frontcache-component-tags" == "promo"

GET {{origin}}/fragments/beacon?page=home
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "0"
body == ""

GET {{origin}}/search?q=lantern
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "0"
duration >= 800
body contains "2 results for"

GET {{origin}}/login
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "0"

GET {{origin}}/cart
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "0"
body contains "Your cart is empty."

GET {{origin}}/robots.txt
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "1d"
body contains "Disallow: /no-crawl/"

GET {{origin}}/static/shop.css
HTTP 200
[Asserts]
header "x-frontcache-component-maxage" == "30d"
header "Content-Type" contains "text/css"

GET {{origin}}/health
HTTP 200
