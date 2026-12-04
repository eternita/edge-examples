#!/bin/sh
# The traffic service's entrypoint (compose.yaml): the arguments name the actors to play.
#   docker compose --profile traffic run --rm traffic shoppers search-flood
#   docker compose --profile traffic run --rm traffic all
set -e
actors="$*"
[ -n "$actors" ] || actors=all
exec k6 run --quiet --env ACTORS="$actors" /traffic/actors.js
