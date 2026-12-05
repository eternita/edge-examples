# Chapter 17 - Admin by address.
#
# /admin/price changes a price and invalidates the edge (chapter 5). The origin does not check who
# calls it; the edge does: admin-office (guard-rules.conf) refuses /admin/ to any address outside
# conf/admins.txt - on this laptop the private ranges, which is the office, and never the
# internet the simulator plays.
#
# The address is the one the edge resolves through trusted-proxies (chapter 13), walking
# X-Forwarded-For right to left. A client cannot claim the office: whatever it writes is to the left
# of the address the CDN saw and appended.

POST {{origin}}/origin/stats/reset
HTTP 200

# -- the scanner, through the CDN: refused at the edge
POST {{cdn}}/admin/price
X-Forwarded-For: 203.0.113.15
[Form]
id: 1
price: 0.01
HTTP 403
[Asserts]
header "Cache-Control" contains "no-store"

# -- the scanner claiming the office: the CDN appends the address it saw, and that is the one read
POST {{cdn}}/admin/price
X-Forwarded-For: 10.0.0.5, 203.0.113.15
[Form]
id: 1
price: 0.01
HTTP 403

# -- the number: none of it reached the origin
GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['POST /admin/price']" not exists

# -- from the office - a container on the compose network, a private address - it works
POST {{edge}}/admin/price
[Form]
id: 1
price: 88.19
HTTP 200
[Asserts]
jsonpath "$.price" == "88.19"

GET {{origin}}/origin/stats
HTTP 200
[Asserts]
jsonpath "$.requests['POST /admin/price']" == 1
