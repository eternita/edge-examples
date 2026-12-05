# The Node origin. Built with the shop/ directory as its context (compose.yaml does that), so it
# can copy the templates, data and static files every origin language shares.
FROM node:24-alpine
WORKDIR /app/origins/node
COPY origins/node/package.json origins/node/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY origins/node/server.js ./
COPY templates /app/templates
COPY data /app/data
COPY static /app/static
ENV SHOP_ROOT=/app PORT=8000 NODE_ENV=production
USER node
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8000/health || exit 1
CMD ["node", "server.js"]
