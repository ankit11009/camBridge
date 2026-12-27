#!/bin/sh
# Prepare a fresh loopback-only installation. Never replace existing secrets.
set -eu
cd "$(dirname "$0")/.."
umask 077
if [ -e .env.production ] || [ -e certs/fullchain.pem ] || [ -e certs/privkey.pem ]; then
  echo 'Production configuration or certificate already exists. Preserve its keys.' >&2
  exit 1
fi
mkdir -p certs
openssl req -x509 -newkey rsa:3072 -nodes -days 90 -subj /CN=localhost \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' \
  -keyout certs/privkey.pem -out certs/fullchain.pem
cat >.env.production <<VARS
POSTGRES_USER=cambridge
POSTGRES_DB=cambridge
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_ACCESS_SECRET=$(openssl rand -hex 48)
JWT_REFRESH_SECRET=$(openssl rand -hex 48)
CRYPTO_KEY=$(openssl rand -hex 32)
REGISTRATION_CODE=$(openssl rand -hex 24)
CORS_ORIGIN=https://localhost:8443
CAMERA_HOSTS=
BIND_IP=127.0.0.1
HTTPS_PORT=8443
BACKEND_TARGET=detector
VARS
echo 'Created local settings. Back up .env.production and configure CAMERA_HOSTS before adding real cameras.'
