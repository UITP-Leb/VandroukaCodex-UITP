#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The link to the active release, so the timer always runs the current code.
SERVER_DIR="${SERVER_DIR:-/var/www/vandrouka-current/server}"
NPM_BIN="${NPM_BIN:-$(command -v npm || true)}"

if [ "$(id -u)" -ne 0 ]; then
  echo "[backup-timer] ERROR: run as root (systemd unit installation requires /etc/systemd/system)" >&2
  exit 2
fi
if [ -z "$NPM_BIN" ]; then
  echo "[backup-timer] ERROR: npm not found in PATH" >&2
  exit 3
fi
SERVICES=(vandrouka-db-backup.service vandrouka-db-backup-failed.service)
for service in "${SERVICES[@]}"; do
  if [ ! -f "$ROOT_DIR/ops/systemd/$service" ]; then
    echo "[backup-timer] ERROR: service template missing: $service" >&2
    exit 4
  fi
done
if [ ! -f "$SERVER_DIR/package.json" ]; then
  echo "[backup-timer] ERROR: server runtime directory not found: $SERVER_DIR" >&2
  exit 5
fi
if [ ! -f "$SERVER_DIR/.env.production" ] && [ ! -f "$SERVER_DIR/.env" ]; then
  echo "[backup-timer] ERROR: no settings file of the server in $SERVER_DIR" >&2
  exit 6
fi

escape_sed() { printf '%s' "$1" | sed 's/[&|]/\\&/g'; }
server_escaped="$(escape_sed "$SERVER_DIR")"
npm_escaped="$(escape_sed "$NPM_BIN")"

for service in "${SERVICES[@]}"; do
  sed \
    -e "s|__SERVER_DIR__|$server_escaped|g" \
    -e "s|__NPM_BIN__|$npm_escaped|g" \
    "$ROOT_DIR/ops/systemd/$service" \
    > "/etc/systemd/system/$service"
  chmod 0644 "/etc/systemd/system/$service"
done
cp "$ROOT_DIR/ops/systemd/vandrouka-db-backup.timer" /etc/systemd/system/vandrouka-db-backup.timer
chmod 0644 /etc/systemd/system/vandrouka-db-backup.timer

systemctl daemon-reload
systemctl enable --now vandrouka-db-backup.timer
systemctl --no-pager status vandrouka-db-backup.timer || true
systemctl list-timers --all --no-pager | grep -F 'vandrouka-db-backup' || true

echo "[backup-timer] installed: daily around 03:20 with Persistent=true"
