# Run first by the suite (compose.yaml): undo what a failed run may have left behind, so one failure
# does not cascade into every file of the next run. Each chapter that changes these also resets them.

# -- the origin healthy again
POST {{origin}}/origin/chaos
{"mode": "ok"}
HTTP 200

# -- every circuit breaker closed, with an empty rolling window
GET {{edge}}/frontcache-io?action=reload-resilience
Authorization: Bearer {{api_key}}
HTTP 200
