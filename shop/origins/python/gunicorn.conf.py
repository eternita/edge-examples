# gunicorn settings for the Edge Supply origin: `gunicorn -c gunicorn.conf.py server:app`.
import os

bind = f"0.0.0.0:{os.environ.get('PORT') or 8000}"

# ONE worker process, and threads for the concurrency. The sessions, carts, prices, counters and
# the chaos switch live in the process's memory (SPEC.md §5, §6), so a second worker would be a
# second store with its own /origin/stats. A request sleeping in a "query", in the search or in
# chaos `slow` holds one thread and nothing else, so 64 of them can wait at once.
workers = 1
worker_class = "gthread"
threads = 64

# Node's keep-alive timeout, so the edge's pooled connections are closed no sooner than there.
keepalive = 5
# A combined request carries its members in the query string (fc-part-0 ... fc-part-99).
limit_request_line = 8190
# No gunicornc control socket: nothing here uses it, and the image's user has no home to put it in.
control_socket_disable = True
