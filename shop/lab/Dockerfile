# The lab (README.md beside this file): plain Node, and the k6 binary that runs the simulator's actors.
# The actors' script and the catalogue are not copied in: compose.yaml mounts ../traffic and ../data, so the
# lab runs exactly the script `docker compose run traffic` does.
#
# K6_IMAGE is the traffic service's image in compose.yaml; the two move together.
ARG K6_IMAGE=grafana/k6:2.4.0
FROM ${K6_IMAGE} AS k6

FROM node:24-alpine
COPY --from=k6 /usr/bin/k6 /usr/bin/k6
WORKDIR /app
COPY server.js ./
COPY public ./public
ENV PORT=8090 NODE_ENV=production
USER node
EXPOSE 8090
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8090/health || exit 1
CMD ["node", "server.js"]
