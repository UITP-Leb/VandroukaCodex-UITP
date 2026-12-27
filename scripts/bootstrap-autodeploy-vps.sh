#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="${DEPLOY_DIR:-/var/www/vandrouka-git}"
# The same file as in deploy.sh: every release links it as server/.env.
SERVER_ENV="${DEPLOY_SERVER_ENV_SOURCE:-${DEPLOY_SHARED_SERVER_DIR:-/var/www/vandrouka/server}/.env.production}"
STATE_DIR="${DEPLOY_STATE_DIR:-/var/lib/vandrouka-deploy}"
ROTATE_SECRET=0
DEPLOY_NOW=0

for arg in "$@"; do
  case "$arg" in
    --rotate-secret) ROTATE_SECRET=1 ;;
    --deploy-now) DEPLOY_NOW=1 ;;
    *) echo "Unknown option: $arg"; exit 2 ;;
  esac
done

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this bootstrap as root."
  exit 1
fi
for required in "$REPO_DIR/deploy.sh" "$SERVER_ENV"; do
  if [ ! -f "$required" ]; then
    echo "Expected file is missing: $required"
    exit 1
  fi
done

# The repository that may release: the given one, the one already set on this server, or the origin of the
# checkout, which the runner fetches from in any case.
EXPECTED_REPO="${DEPLOY_EXPECTED_REPO:-$(sed -n 's/^DEPLOY_EXPECTED_REPO=//p' "$SERVER_ENV" | tail -n 1 | tr -d "\"'\r")}"
if [ -z "$EXPECTED_REPO" ]; then
  EXPECTED_REPO="$(git -C "$REPO_DIR" remote get-url origin | sed -E 's#/+$##; s#\.git$##; s#^.*[:/]([^/:]+/[^/:]+)$#\1#')"
fi

mkdir -p "$STATE_DIR" /var/www/vandrouka-releases
chmod 700 "$STATE_DIR"
install -m 700 "$REPO_DIR/deploy.sh" "$STATE_DIR/deploy-runner.sh"

upsert_env() {
  local key="$1"
  local value="$2"
  if grep -q "^${key}=" "$SERVER_ENV"; then
    sed -i "s#^${key}=.*#${key}=${value}#" "$SERVER_ENV"
  else
    printf '\n%s=%s\n' "$key" "$value" >> "$SERVER_ENV"
  fi
}

upsert_env DEPLOY_DIR "$REPO_DIR"
upsert_env DEPLOY_STATE_DIR "$STATE_DIR"
upsert_env DEPLOY_SCRIPT_PATH "$STATE_DIR/deploy-runner.sh"
upsert_env DEPLOY_LOG_PATH "$STATE_DIR/deploy.log"
upsert_env DEPLOY_EXPECTED_REPO "$EXPECTED_REPO"
upsert_env DEPLOY_TIMEOUT_MS "1800000"

read_secret() {
  sed -n 's/^DEPLOY_SECRET=//p' "$SERVER_ENV" | tail -n 1 | tr -d "\"'\r"
}

old_secret="$(read_secret)"
if [ "$ROTATE_SECRET" -eq 1 ] || [ -z "$old_secret" ]; then
  secret="$(openssl rand -hex 32)"
  upsert_env DEPLOY_SECRET "$secret"
  umask 077
  printf '%s\n' "$secret" > /root/.vandrouka_deploy_secret
  echo "A fresh deploy token was written to /root/.vandrouka_deploy_secret"
  echo "Copy that value into GitHub secret VANDROUKA_DEPLOY_TOKEN."
fi

# Without --update-env: it would store the variables of this shell in PM2, where they win over the file.
pm2 restart vandrouka-server

echo "Autodeploy VPS bootstrap installed."
echo "DEPLOY_SCRIPT_PATH=$STATE_DIR/deploy-runner.sh"
echo "DEPLOY_STATE_DIR=$STATE_DIR"
echo "DEPLOY_EXPECTED_REPO=$EXPECTED_REPO"

if [ "$DEPLOY_NOW" -eq 1 ]; then
  echo "Running the current origin/deploy candidate through the transactional runner..."
  DEPLOY_BRANCH=deploy DEPLOY_REPO="$EXPECTED_REPO" DEPLOY_EXPECTED_REPO="$EXPECTED_REPO" \
    bash "$STATE_DIR/deploy-runner.sh"
fi

# What the running server answers to a token. The token goes through standard input, not into the process list.
deploy_status_code() {
  printf 'header = "Authorization: Bearer %s"\n' "$1" \
    | curl --silent --output /dev/null --write-out '%{http_code}' --max-time 15 --config - \
      "http://127.0.0.1:4000/api/deploy/status" || true
}

echo "Checking that the running server uses the token of $SERVER_ENV..."
answer=000
for _ in $(seq 1 30); do
  answer="$(deploy_status_code "$(read_secret)")"
  if [ "$answer" != 000 ]; then break; fi
  sleep 2
done
if [ "$answer" != 200 ]; then
  echo "ERROR: the running server refuses the current deploy token (answer $answer)."
  echo "It still works with other settings. Finish a release with --deploy-now, then run this script again."
  exit 1
fi
if [ -n "$old_secret" ] && [ "$old_secret" != "$(read_secret)" ] && [ "$(deploy_status_code "$old_secret")" != 401 ]; then
  echo "ERROR: the running server still accepts the previous deploy token."
  exit 1
fi
echo "The running server accepts the current deploy token only."
