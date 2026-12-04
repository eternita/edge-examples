# syntax=docker/dockerfile:1
# The PHP origin: PHP 8.4 under Apache (mod_php, prefork), plus APCu for the state every request
# shares. Built with the shop/ directory as its context (compose.yaml does that), so it can copy the
# templates, data and static files every origin language shares.

# Composer only resolves the vendor/ directory; the image runs no Composer.
FROM composer:2.11 AS vendor
WORKDIR /app
COPY origins/php/composer.json origins/php/composer.lock ./
RUN --mount=type=cache,target=/tmp/cache \
    composer install --no-dev --no-interaction --no-progress --classmap-authoritative

FROM php:8.4-apache
# APCu: shared memory for sessions, carts, prices, counters and the chaos switch (see index.php).
RUN --mount=type=cache,target=/tmp/pear \
    pecl install apcu-5.1.28 && docker-php-ext-enable apcu
# Apache hands everything to index.php (apache.conf). Off: the default site and port 80, the access
# log, Apache's own pages and aliases (/icons/, /server-status, directory listings, MultiViews), and
# gzip - Node does not compress, and the edge reads the origin's markup as it is.
RUN a2dissite 000-default \
 && a2disconf other-vhosts-access-log serve-cgi-bin localized-error-pages \
 && a2dismod -f autoindex negotiation status deflate \
 && rm /etc/apache2/mods-enabled/alias.conf \
 && : > /etc/apache2/ports.conf
COPY origins/php/apache.conf /etc/apache2/sites-enabled/shop.conf
COPY origins/php/php.ini /usr/local/etc/php/conf.d/shop.ini
WORKDIR /app/origins/php
COPY --from=vendor /app/vendor ./vendor
COPY origins/php/index.php ./
COPY templates /app/templates
COPY data /app/data
COPY static /app/static
ENV SHOP_ROOT=/app PORT=8000
# Port 8000 needs no root, and the image's Apache directories (run, lock, log) belong to www-data.
USER www-data
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 \
  CMD curl -fsS -o /dev/null "http://127.0.0.1:${PORT}/health" || exit 1
# The base image's CMD: apache2-foreground.
