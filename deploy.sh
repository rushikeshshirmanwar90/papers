#!/usr/bin/env bash
# ============================================================================
# One-command deploy to the Hostinger VPS.
#
#   ./deploy.sh <vps-ip>
#
# Run it on your Mac, from any folder. It asks for the VPS root password once,
# then:
#   1. installs Docker on the VPS (skipped if it is already there)
#   2. copies docker-compose.yml and .env to /opt/quest on the VPS
#   3. downloads the latest exponentor/quest image and (re)starts everything
#   4. checks that the API answers
#
# Run it again any time to update the server to the newest image.
# ============================================================================
set -euo pipefail

VPS="${1:?Usage: ./deploy.sh <vps-ip>}"
HOST="root@$VPS"
HERE="$(cd "$(dirname "$0")" && pwd)"
REMOTE=/opt/quest

# One SSH connection for every step, so the password is asked only once.
SOCK="$HOME/.ssh/quest-deploy-%r@%h:%p"
SSH_OPTS=(-o ControlMaster=auto -o "ControlPath=$SOCK" -o ControlPersist=120 -o StrictHostKeyChecking=accept-new)

[ -f "$HERE/.env" ] || { echo "Missing $HERE/.env"; exit 1; }
grep -qE '^REDIS_PASSWORD=.+' "$HERE/.env" || { echo "Add REDIS_PASSWORD=... to .env (e.g. openssl rand -hex 24)"; exit 1; }

# Inside a container 127.0.0.1 is the container itself, so an Ollama address like that can never work on the
# server. (.env.local holds the Mac's address; .env is copied to the VPS.)
if grep -qE '^AI_LEARNING_OLLAMA_URL=.*(127\.0\.0\.1|localhost|host\.docker\.internal)' "$HERE/.env"; then
  echo "AI_LEARNING_OLLAMA_URL in .env points at this computer (127.0.0.1, localhost or host.docker.internal)."
  echo "The containers on the VPS can't reach that. Put the server's address in .env, e.g. http://ollama:11434,"
  echo "and keep the Mac's address in .env.local (questAI.md section 13)."
  exit 1
fi

echo "==> 1/4 Docker on the VPS"
ssh "${SSH_OPTS[@]}" "$HOST" 'command -v docker >/dev/null 2>&1 && docker --version || (curl -fsSL https://get.docker.com | sh)'

echo "==> 2/4 Copying docker-compose.yml and .env to $REMOTE"
ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p $REMOTE"
scp "${SSH_OPTS[@]}" "$HERE/docker-compose.yml" "$HERE/.env" "$HOST:$REMOTE/"
ssh "${SSH_OPTS[@]}" "$HOST" "chmod 600 $REMOTE/.env"

echo "==> 3/4 Downloading the image and starting the services"
ssh "${SSH_OPTS[@]}" "$HOST" "cd $REMOTE && docker compose pull && docker compose up -d --no-build --remove-orphans && docker compose ps"

echo "==> 4/4 Checking the API (waits up to 60 s)"
ssh "${SSH_OPTS[@]}" "$HOST" '
  for i in $(seq 1 30); do
    code=$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3010/api/health || true)
    if [ "$code" = "200" ]; then echo "API is up (HTTP 200)"; exit 0; fi
    sleep 2
  done
  echo "API did not answer yet. Last 50 log lines of web:"
  cd /opt/quest && docker compose logs --tail 50 web
  exit 1'

ssh "${SSH_OPTS[@]}" -O exit "$HOST" 2>/dev/null || true
echo "Done."
