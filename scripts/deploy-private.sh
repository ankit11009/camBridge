#!/bin/sh
# Use after initializing a new installation or verifying a database upgrade.
set -eu
cd "$(dirname "$0")/.."
for item in .env.production certs/fullchain.pem certs/privkey.pem; do
  if [ ! -s "$item" ]; then
    echo "Missing $item. See docs/operations.md for setup and upgrade instructions." >&2
    exit 1
  fi
done
private_compose() {
  docker compose -p cambridge-private --env-file .env.production -f docker-compose.prod.yml "$@"
}
private_compose config --quiet
private_compose up --build -d --wait --wait-timeout 240
# Re-resolve the private API address if Compose replaced its container.
private_compose exec -T frontend nginx -s reload
private_compose ps
