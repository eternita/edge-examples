# The demo sign-in, the cart and the personal fragments (SPEC.md §5).

GET {{origin}}/account
HTTP 302
[Asserts]
header "Location" == "/login?return=%2Faccount"

POST {{origin}}/login
[Form]
name: Alex
return: /p/2
HTTP 303
[Asserts]
header "Location" == "/p/2"
cookie "shop_session" exists
cookie "shop_session[HttpOnly]" exists

# An empty name is the one way to fail.
POST {{origin}}/login
[Form]
name:
HTTP 400

# A return address off this site is ignored.
POST {{origin}}/login
[Form]
name: Alex
return: //evil.example/
HTTP 303
[Asserts]
header "Location" == "/account"

GET {{origin}}/fragments/greeting
HTTP 200
[Asserts]
body contains "Hi, Alex"

POST {{origin}}/cart/add
[Form]
id: 5
return: /p/5
HTTP 303
[Asserts]
header "Location" == "/p/5"

POST {{origin}}/cart/add
[Form]
id: 5
HTTP 303
[Asserts]
header "Location" == "/cart"

GET {{origin}}/fragments/cart-badge
HTTP 200
[Asserts]
body contains "Cart (2)"

GET {{origin}}/cart
HTTP 200
[Asserts]
body contains "href=\"/p/5\""

POST {{origin}}/checkout
HTTP 200
[Asserts]
body contains "Order <strong>#1001</strong>"

GET {{origin}}/fragments/cart-badge
HTTP 200
[Asserts]
body contains "Cart (0)"

GET {{origin}}/account
HTTP 200
[Asserts]
body contains "#1001"

POST {{origin}}/logout
HTTP 303
[Asserts]
header "Location" == "/"

GET {{origin}}/fragments/greeting
HTTP 200
[Asserts]
body contains "Sign in"
