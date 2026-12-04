# syntax=docker/dockerfile:1
# The Java origin. Built with the shop/ directory as its context (compose.yaml does that), so it can
# copy the templates, data and static files every origin language shares.
#
# The first build downloads Spring Boot and Frontcache (a few minutes); the Maven cache mount keeps
# later builds to the compile.
FROM maven:3.9-eclipse-temurin-25 AS build
WORKDIR /src
COPY origins/java/pom.xml ./
RUN --mount=type=cache,target=/root/.m2 mvn -B -q dependency:go-offline
COPY origins/java/src ./src
RUN --mount=type=cache,target=/root/.m2 mvn -B -q package -DskipTests \
 && java -Djarmode=tools -jar target/shop.jar extract --layers --launcher --destination /extracted

FROM eclipse-temurin:25-jre
# curl, for the health check (the JRE image has neither curl nor wget)
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home-dir /app shop \
 && mkdir -p /app/FRONTCACHE_HOME/conf /app/FRONTCACHE_HOME/fallbacks /app/FRONTCACHE_HOME/cache /app/FRONTCACHE_HOME/logs \
 && chown -R shop /app/FRONTCACHE_HOME
WORKDIR /app/origins/java
# the layers Spring Boot splits the jar into, least often changed first
COPY --from=build /extracted/dependencies/ ./
COPY --from=build /extracted/spring-boot-loader/ ./
COPY --from=build /extracted/snapshot-dependencies/ ./
COPY --from=build /extracted/application/ ./
COPY templates /app/templates
COPY data /app/data
COPY static /app/static
# FRONTCACHE_HOME is read only by the filter profile, which mounts frontcache/conf into it. Frontcache
# reads the variable; its fc-logback.xml names the same directory as the frontcache.home property.
ENV SHOP_ROOT=/app PORT=8000 FRONTCACHE_HOME=/app/FRONTCACHE_HOME
USER shop
EXPOSE 8000 9080
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=3 \
  CMD curl -fsS -o /dev/null http://127.0.0.1:8000/health || exit 1
CMD ["java", "-Dfrontcache.home=/app/FRONTCACHE_HOME", "org.springframework.boot.loader.launch.JarLauncher"]
