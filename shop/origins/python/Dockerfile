# syntax=docker/dockerfile:1
# The Python origin. Built with the shop/ directory as its context (compose.yaml does that), so it
# can copy the templates, data and static files every origin language shares.
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_ROOT_USER_ACTION=ignore
WORKDIR /app/origins/python
COPY origins/python/requirements.txt ./
RUN --mount=type=cache,target=/root/.cache/pip pip install -r requirements.txt
COPY origins/python/server.py origins/python/gunicorn.conf.py ./
COPY templates /app/templates
COPY data /app/data
COPY static /app/static
ENV SHOP_ROOT=/app PORT=8000
USER nobody
EXPOSE 8000
# The slim image has no curl or wget, so Python does the GET.
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2)"]
CMD ["gunicorn", "-c", "gunicorn.conf.py", "server:app"]
