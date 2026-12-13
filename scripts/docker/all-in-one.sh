#!/bin/sh
# Runs everything in ONE container (Dockerfile target "all-in-one"):
#   redis-cache 127.0.0.1:6379  (may evict, not saved)
#   redis-queue 127.0.0.1:6380  (never evicts, saved to /data/redis-queue)
#   the worker  (node dist/worker.js)
#   the API     (node server.js, port 3000)
# Redis listens inside the container only, so no password is needed.
# If any of them stops, the container stops (restart it with --restart always).
set -e
mkdir -p /data/redis-queue

# Always the Redis servers in this container, even if --env-file sets others.
export REDIS_CACHE_URL=redis://127.0.0.1:6379
export REDIS_QUEUE_URL=redis://127.0.0.1:6380
unset REDIS_URL

redis-server --bind 127.0.0.1 --port 6379 --maxmemory "${REDIS_CACHE_MAXMEMORY:-256mb}" \
  --maxmemory-policy allkeys-lru --save '' --appendonly no &
CACHE=$!
redis-server --bind 127.0.0.1 --port 6380 --maxmemory "${REDIS_QUEUE_MAXMEMORY:-128mb}" \
  --maxmemory-policy noeviction --appendonly yes --appendfsync everysec --dir /data/redis-queue &
QUEUE=$!
until redis-cli -p 6380 ping >/dev/null 2>&1; do sleep 0.2; done

node dist/worker.js &
WORKER=$!
node server.js &
WEB=$!

stop() {
  kill -TERM "$WEB" "$WORKER" 2>/dev/null || true
  wait "$WEB" "$WORKER" 2>/dev/null || true
  redis-cli -p 6380 shutdown 2>/dev/null || true
  redis-cli -p 6379 shutdown nosave 2>/dev/null || true
  exit 0
}
trap stop TERM INT

# Wait until one process exits, then stop the rest.
while kill -0 "$CACHE" "$QUEUE" "$WORKER" "$WEB" 2>/dev/null; do sleep 2; done
echo "all-in-one: a process stopped; stopping the container" >&2
stop
