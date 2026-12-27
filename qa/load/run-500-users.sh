#!/usr/bin/env bash
set -euo pipefail
# No default address: on the production server the usual ports belong to the live site.
: "${APP_URL:?Set APP_URL to the site of a test installation, for example http://127.0.0.1:3100}"
: "${BACKEND_URL:?Set BACKEND_URL to the API of a test installation, for example http://127.0.0.1:4100}"
: "${MAX_USERS:=500}"
: "${WS_USERS:=0}"
export APP_URL BACKEND_URL MAX_USERS WS_USERS
if ! command -v k6 >/dev/null 2>&1; then
  echo "k6 is not installed. Install k6 or use: node qa/load/node-load-500.mjs" >&2
  exit 2
fi
echo "[qa500] APP_URL=$APP_URL BACKEND_URL=$BACKEND_URL users=$MAX_USERS ws=$WS_USERS"
exec k6 run qa/load/k6-platform-500.js
