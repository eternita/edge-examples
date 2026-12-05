#!/bin/sh
# Edge Supply - the tls profile's certificate. The nginx image runs this from /docker-entrypoint.d before
# it starts: on first start it makes a self-signed certificate for localhost in the nginx-tls volume,
# and after that it leaves the one there alone. A demo certificate: curl needs -k, a browser warns.
set -eu
dir=/etc/nginx/tls
[ -s "$dir/front-door.crt" ] && [ -s "$dir/front-door.key" ] && exit 0
mkdir -p "$dir"
openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
  -keyout "$dir/front-door.key" -out "$dir/front-door.crt" \
  -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" 2>/dev/null
echo "make-cert.sh: a self-signed certificate for localhost in $dir"
