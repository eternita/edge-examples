# POST /admin/price (SPEC.md §8): change a price, then invalidate its tag at every edge.

POST {{origin}}/admin/price
[Form]
id: 9999
price: 10.00
HTTP 400

POST {{origin}}/admin/price
[Form]
id: 6
price: ten
HTTP 400

POST {{origin}}/admin/price
[Form]
id: 6
price: 19.5
HTTP 200
[Asserts]
jsonpath "$.id" == 6
jsonpath "$.price" == "19.50"
jsonpath "$.tag" == "product-6"
jsonpath "$.edges" count >= 1

GET {{origin}}/fragments/product-card?id=6
HTTP 200
[Asserts]
body contains "$19.50"

# Put it back as data/products.json has it.
POST {{origin}}/admin/price
[Form]
id: 6
price: 124.09
HTTP 200
