# Chapter 20 - Metrics and logs.
#
# Needs the metrics profile (Prometheus and Grafana), which `up` does not start:
#   docker compose --profile metrics up -d --wait
#   docker compose --profile metrics --profile tests run --rm tests --test edge/chapter-20.hurl
#
# The edge serves Prometheus's text format at /fc-metrics (front-cache.metrics.export=prometheus), behind
# the api key like the rest of its management surface. Prometheus scrapes it every five seconds
# (metrics/prometheus.yml), and Grafana draws the Edge Supply board from Prometheus.

# -- /fc-metrics asks for the key...
GET {{edge}}/fc-metrics
HTTP 401

# -- ...and with it, the series the board is drawn from. A page as a browser and one as a crawler first,
# so the visitor counters have something in them.
GET {{edge}}/p/14
Sec-Fetch-Mode: navigate
Accept-Language: en-US
HTTP 200

GET {{edge}}/p/14
User-Agent: Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)
HTTP 200

GET {{edge}}/fc-metrics
Authorization: Bearer {{api_key}}
HTTP 200
[Asserts]
header "Content-Type" contains "text/plain"
body contains "frontcache_cache_reads_total{result=\"hit\""
body contains "frontcache_visitor_requests_total{type=\"guest\"}"
body contains "frontcache_visitor_requests_total{type=\"bot\"}"
body contains "frontcache_guard_actions_total{name=\"search-flood\",result=\"rejected\"}"
body contains "frontcache_resilience4j_circuitbreaker_state{name=\"Cache-Miss\",state=\"closed\"} 1.0"
# nothing is labelled by URL: a page cache's URLs are unbounded, a metric's labels must not be
body not contains "/p/14"

# -- Prometheus scrapes the edge (up is 1 once a scrape has succeeded)
GET {{prometheus}}/api/v1/query
[Query]
query: up{job="frontcache",instance="edge"}
[Options]
retry: 20
retry-interval: 1000
HTTP 200
[Asserts]
jsonpath "$.data.result[0].value[1]" == "1"

# -- the number: pages by visitor type, as the board's panel asks for it - a crawler among them
GET {{prometheus}}/api/v1/query
[Query]
query: sum by (type) (frontcache_visitor_requests_total{instance="edge"})
[Options]
retry: 20
retry-interval: 1000
HTTP 200
[Asserts]
jsonpath "$.data.result[?(@.metric.type=='bot')].value[1]" toFloat >= 1
jsonpath "$.data.result[?(@.metric.type=='guest')].value[1]" toFloat >= 1

# -- Grafana is up, with the board provisioned and its data source
GET {{grafana}}/api/health
HTTP 200
[Asserts]
jsonpath "$.database" == "ok"

GET {{grafana}}/api/dashboards/uid/edge-supply
HTTP 200
[Asserts]
jsonpath "$.dashboard.title" == "Edge Supply"
jsonpath "$.dashboard.panels" count >= 8

GET {{grafana}}/api/datasources/uid/prometheus/health
HTTP 200
[Asserts]
jsonpath "$.status" == "OK"
