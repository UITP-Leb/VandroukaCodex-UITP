#!/usr/bin/env bash
set -Eeuo pipefail

REPO_DIR="${DEPLOY_DIR:-/var/www/vandrouka-git}"
RELEASES_DIR="${DEPLOY_RELEASES_DIR:-/var/www/vandrouka-releases}"
SHARED_SERVER_DIR="${DEPLOY_SHARED_SERVER_DIR:-/var/www/vandrouka/server}"
STATE_DIR="${DEPLOY_STATE_DIR:-/var/lib/vandrouka-deploy}"
STATE_FILE="$STATE_DIR/status.json"
LAST_GOOD_FILE="$STATE_DIR/last-good-sha"
LOCK_FILE="$STATE_DIR/deploy.lock"
LOG_FILE="${DEPLOY_LOG_PATH:-$STATE_DIR/deploy.log}"
EXIT_CODE_FILE="$STATE_DIR/runner-exit-code"
BACKUP_DIR="${DEPLOY_BACKUP_DIR:-/var/backups/vandrouka/postgres}"
MIN_FREE_MB="${DEPLOY_MIN_FREE_MB:-3072}"
CURRENT_LINK="${DEPLOY_CURRENT_LINK:-/var/www/vandrouka-current}"
PREVIOUS_LINK="$(readlink "$CURRENT_LINK" 2>/dev/null || true)"
PUBLIC_URL="${PUBLIC_URL:-https://beltripplanner.com}"
EXPECTED_REPO="${DEPLOY_EXPECTED_REPO:-ChunChunMaruOfficial/vandrouka}"
TARGET_REF="${DEPLOY_REF:-}"
TARGET_REPO="${DEPLOY_REPO:-$EXPECTED_REPO}"
TARGET_BRANCH="${DEPLOY_BRANCH:-deploy}"
CLIENT_ENV_SOURCE="${DEPLOY_CLIENT_ENV_SOURCE:-$REPO_DIR/client/.env.local}"
SERVER_ENV_SOURCE="${DEPLOY_SERVER_ENV_SOURCE:-$SHARED_SERVER_DIR/.env.production}"
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
TIME_LIMIT_S=1800
if [[ "${DEPLOY_TIMEOUT_MS:-}" =~ ^[0-9]+$ ]]; then
  TIME_LIMIT_S=$((DEPLOY_TIMEOUT_MS / 1000))
fi
MIN_SWITCH_TIME_S=900
WATCHDOG_PID=""
FINISHED=0
FAILURE_REASON=""
SWITCH_STARTED=0
MUTATION_STARTED=0
DB_BACKUP=""
PM2_DUMP_BACKUP=""
RELEASE_DIR=""
TARGET_SHA=""
PREVIOUS_SHA=""
ROLLBACK_OK=0

mkdir -p "$STATE_DIR" "$RELEASES_DIR"
chmod 700 "$STATE_DIR" || true

# A failure before the fetch must already name the release that the endpoint announced.
if [[ "$TARGET_REF" =~ ^[0-9a-fA-F]{40}$ ]]; then
  TARGET_SHA="$TARGET_REF"
fi
if [ -f "$LAST_GOOD_FILE" ]; then
  PREVIOUS_SHA="$(tr -d '\r\n' < "$LAST_GOOD_FILE")"
else
  PREVIOUS_SHA="$(git -C "$REPO_DIR" rev-parse HEAD 2>/dev/null || true)"
fi

write_state() {
  local status="$1"
  local active_ref="${2:-}"
  local message="${3:-}"
  local finished="${4:-}"
  DEPLOY_STATE_STATUS="$status" \
  DEPLOY_STATE_TARGET="$TARGET_SHA" \
  DEPLOY_STATE_ACTIVE="$active_ref" \
  DEPLOY_STATE_PREVIOUS="$PREVIOUS_SHA" \
  DEPLOY_STATE_RELEASE="$RELEASE_DIR" \
  DEPLOY_STATE_RUN_ID="$RUN_ID" \
  DEPLOY_STATE_MESSAGE="$message" \
  DEPLOY_STATE_FINISHED="$finished" \
  DEPLOY_STATE_FILE="$STATE_FILE" \
  node <<'NODE'
const fs = require('fs');
const path = require('path');
const file = process.env.DEPLOY_STATE_FILE;
const now = new Date().toISOString();
let previous = {};
try { previous = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
const value = {
  status: process.env.DEPLOY_STATE_STATUS || 'unknown',
  targetRef: process.env.DEPLOY_STATE_TARGET || null,
  activeRef: process.env.DEPLOY_STATE_ACTIVE || null,
  previousRef: process.env.DEPLOY_STATE_PREVIOUS || null,
  releaseDir: process.env.DEPLOY_STATE_RELEASE || null,
  runId: process.env.DEPLOY_STATE_RUN_ID || null,
  message: process.env.DEPLOY_STATE_MESSAGE || null,
  startedAt: previous.startedAt || now,
  updatedAt: now,
  finishedAt: process.env.DEPLOY_STATE_FINISHED === '1' ? now : null,
};
fs.mkdirSync(path.dirname(file), { recursive: true });
const tmp = `${file}.${process.pid}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
fs.renameSync(tmp, file);
NODE
}

# Drops every exported variable that matches none of the given names.
keep_only_env() {
  local env_name env_pattern
  for env_name in $(compgen -e); do
    for env_pattern in "$@"; do
      # shellcheck disable=SC2053 # the names are patterns
      if [[ "$env_name" == $env_pattern ]]; then continue 2; fi
    done
    unset "$env_name" 2>/dev/null || true
  done
}

if [ "${1:-}" != "--detached" ]; then
  exec 9>"$LOCK_FILE"
fi
if ! flock -n 9; then
  echo "[deploy] Another deployment already owns $LOCK_FILE"
  if [ -n "$TARGET_SHA" ] && grep -q '"status": "queued"' "$STATE_FILE" 2>/dev/null; then
    write_state "failed" "$PREVIOUS_SHA" "another deployment is running" 1
  fi
  exit 75
fi

# `pm2 stop` ends every descendant of the server that received the webhook, and a lost SSH connection
# ends the programs of its terminal. A release must survive both, so it runs in a session of its own
# that belongs to init. This process only waits for the result. The lock goes over on descriptor 9.
if [ "${1:-}" != "--detached" ]; then
  # The webhook hands over the environment of the running server: NODE_ENV=production skips the build
  # tools in `npm ci`, and old settings would win over the env files.
  keep_only_env PATH HOME USER LOGNAME SHELL PWD TERM TMPDIR LANG 'LC_*' TZ PM2_HOME NODE_OPTIONS \
    NODE_EXTRA_CA_CERTS '*_PROXY' '*_proxy' SSH_AUTH_SOCK 'GIT_*' PUBLIC_URL 'DEPLOY_*'
  unset DEPLOY_SECRET
  rm -f "$EXIT_CODE_FILE"
  if [ -f /dev/stdout ]; then
    FOLLOWED_FILE=/dev/null
    exec 3>&1
  else
    FOLLOWED_FILE="$LOG_FILE"
    (umask 077 && : > "$LOG_FILE")
    exec 3>>"$LOG_FILE"
  fi
  RUNNER_PID="$(setsid bash "$0" --detached </dev/null >&3 2>&3 3>&- & echo $!)"
  exec 3>&- 9>&-
  if [ "$FOLLOWED_FILE" != /dev/null ]; then
    trap 'echo "[deploy] The release goes on without this terminal: pid=$RUNNER_PID log=$LOG_FILE"; exit 130' INT TERM HUP
  fi
  tail -n +1 -f --pid="$RUNNER_PID" "$FOLLOWED_FILE"
  exit "$(cat "$EXIT_CODE_FILE" 2>/dev/null || echo 1)"
fi

# Ends a release that hangs. Only the way forward has a limit: a rollback always runs to its end.
stop_watchdog() {
  if [ -n "$WATCHDOG_PID" ]; then
    kill "$WATCHDOG_PID" 2>/dev/null || true
    WATCHDOG_PID=""
  fi
}

start_watchdog() {
  local deadline="$1"
  stop_watchdog
  (
    trap - ERR TERM INT HUP
    exec 9>&-
    while kill -0 "$$" 2>/dev/null; do
      if [ "$SECONDS" -ge "$deadline" ]; then
        echo "[deploy] Time limit reached after ${SECONDS}s."
        kill -TERM -- "-$$"
      fi
      sleep 5
    done
  ) &
  WATCHDOG_PID=$!
}

refuse() {
  FAILURE_REASON="$1"
  echo "[deploy] ERROR: $1"
  exit 2
}

ensure_build_swap() {
  if swapon --show | grep -q '/swapfile2'; then
    return 0
  fi
  echo "[deploy] Adding 3G emergency swap for production builds..."
  fallocate -l 3G /swapfile2
  chmod 600 /swapfile2
  mkswap /swapfile2 >/dev/null
  swapon /swapfile2
}

wait_http() {
  local url="$1"
  local attempts="${2:-30}"
  local delay="${3:-3}"
  local i
  for i in $(seq 1 "$attempts"); do
    if curl -fsS --max-time 8 "$url" >/dev/null 2>&1; then
      return 0
    fi
    echo "[deploy] Waiting for $url ($i/$attempts)..."
    sleep "$delay"
  done
  return 1
}

validate_database_backup() {
  local backup="$1"
  local database_url="$2"
  local safe_run_id
  local verify_db
  local prod_counts
  local verify_counts
  local diff_file
  local restore_log
  local count_sql

  safe_run_id="${RUN_ID//[^a-zA-Z0-9_]/_}"
  verify_db="vandrouka_backup_verify_${safe_run_id}"
  prod_counts="$(mktemp)"
  verify_counts="$(mktemp)"
  diff_file="$STATE_DIR/backup-verify-diff-$RUN_ID.txt"
  restore_log="$STATE_DIR/backup-verify-$RUN_ID.log"

  count_sql="
SELECT format(
  'SELECT %L AS table_name, count(*)::bigint AS rows FROM %I.%I;',
  table_schema || '.' || table_name,
  table_schema,
  table_name
)
FROM information_schema.tables
WHERE table_schema IN ('public','cms')
  AND table_type='BASE TABLE'
ORDER BY table_schema, table_name;
"

  echo "[deploy] Verifying backup archive integrity..."

  if ! pg_restore --list "$backup" >/dev/null 2>&1; then
    echo "[deploy] ERROR: database backup archive is unreadable."
    rm -f "$prod_counts" "$verify_counts"
    return 1
  fi

  sudo -u postgres dropdb --if-exists "$verify_db" >/dev/null 2>&1 || true

  if ! sudo -u postgres createdb -T template0 "$verify_db"; then
    echo "[deploy] ERROR: could not create backup verification database."
    rm -f "$prod_counts" "$verify_counts"
    return 1
  fi

  echo "[deploy] Restoring backup into isolated verification database..."

  if ! cat "$backup" | sudo -u postgres pg_restore \
    --no-owner \
    --no-privileges \
    --exit-on-error \
    --dbname="$verify_db" \
    >"$restore_log" 2>&1
  then
    echo "[deploy] ERROR: backup cannot be fully restored."
    tail -n 40 "$restore_log" || true
    sudo -u postgres dropdb --if-exists "$verify_db" >/dev/null 2>&1 || true
    rm -f "$prod_counts" "$verify_counts"
    return 1
  fi

  echo "[deploy] Comparing production table counts with restored snapshot..."

  if ! (
    psql "$database_url" -Atc "$count_sql" \
      | psql "$database_url" -AtF '|' \
      > "$prod_counts"
  ); then
    echo "[deploy] ERROR: could not inventory production database."
    sudo -u postgres dropdb --if-exists "$verify_db" >/dev/null 2>&1 || true
    rm -f "$prod_counts" "$verify_counts"
    return 1
  fi

  if ! (
    sudo -u postgres psql "$verify_db" -Atc "$count_sql" \
      | sudo -u postgres psql "$verify_db" -AtF '|' \
      > "$verify_counts"
  ); then
    echo "[deploy] ERROR: could not inventory restored backup."
    sudo -u postgres dropdb --if-exists "$verify_db" >/dev/null 2>&1 || true
    rm -f "$prod_counts" "$verify_counts"
    return 1
  fi

  sort -o "$prod_counts" "$prod_counts"
  sort -o "$verify_counts" "$verify_counts"

  if ! diff -u "$prod_counts" "$verify_counts" > "$diff_file"; then
    echo "[deploy] ERROR: backup does not contain the exact pre-deploy database state."
    echo "[deploy] Backup validation diff:"
    head -n 120 "$diff_file" || true

    sudo -u postgres dropdb --if-exists "$verify_db" >/dev/null 2>&1 || true
    rm -f "$prod_counts" "$verify_counts"
    return 1
  fi

  sudo -u postgres dropdb --if-exists "$verify_db" >/dev/null 2>&1 || true
  rm -f "$prod_counts" "$verify_counts" "$diff_file"

  echo "[deploy] Database backup verification passed."
  return 0
}

restore_database() {
  if [ -z "$DB_BACKUP" ] || [ ! -f "$DB_BACKUP" ]; then
    echo "[rollback] No database backup is available; database restore skipped."
    return 0
  fi
  echo "[rollback] Restoring pre-deploy database snapshot: $DB_BACKUP"

  # Extensions (for example pgvector) can be owned by postgres while the
  # application connects using a restricted DB role. Keep installed
  # extensions intact during rollback and restore the rest of the dump.
  local restore_list
  local restore_rc

  restore_list="$(mktemp)"

  if ! pg_restore --list "$DB_BACKUP" \
    | awk '!/ EXTENSION / && !/ SCHEMA /' \
    > "$restore_list"
  then
    echo "[rollback] ERROR: could not build restore TOC."
    rm -f "$restore_list"
    return 1
  fi

  # --clean only drops what the dump knows. Tables, functions and types that the candidate added would
  # stay behind, and a foreign key from one of them stops the whole restore. So everything goes first,
  # except the objects of extensions.
  local drop_sql="
DO \$\$
DECLARE
  statement text;
BEGIN
  FOREACH statement IN ARRAY ARRAY(
    SELECT format('DROP %s IF EXISTS %I.%I CASCADE',
      CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE'
        WHEN 'f' THEN 'FOREIGN TABLE' WHEN 'c' THEN 'TYPE' ELSE 'TABLE' END,
      n.nspname, c.relname)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'cms') AND c.relkind IN ('v', 'm', 'r', 'p', 'f', 'S', 'c')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    ORDER BY array_position(ARRAY['v', 'm', 'r', 'p', 'f', 'S', 'c'], c.relkind::text)
  ) || ARRAY(
    SELECT format('DROP ROUTINE IF EXISTS %I.%I(%s) CASCADE', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'cms')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  ) || ARRAY(
    SELECT format('DROP TYPE IF EXISTS %I.%I CASCADE', n.nspname, t.typname)
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname IN ('public', 'cms') AND t.typtype IN ('e', 'd', 'r')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  ) LOOP
    EXECUTE statement;
  END LOOP;
END
\$\$;"

  # CRITICAL SAFETY:
  # The restore is destructive. It MUST run in one PostgreSQL transaction, and COMMIT is sent only
  # after pg_restore has written its whole script. If any DROP/CREATE/COPY step fails, PostgreSQL
  # rolls everything back instead of leaving production half-deleted.
  # A migration that was cut off can go on in its database session and keep its locks, so that ends first.
  local end_sessions="SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname = current_database() AND usename = current_user AND pid <> pg_backend_pid();"
  if {
      printf '%s\n' "$end_sessions" 'BEGIN;' "SET LOCAL client_min_messages = warning;" "SET LOCAL lock_timeout = '5min';" "$drop_sql"
      pg_restore \
        --clean \
        --if-exists \
        --no-owner \
        --no-privileges \
        --use-list="$restore_list" \
        --file=- \
        "$DB_BACKUP" && echo 'COMMIT;'
    } | psql "$DATABASE_URL" --no-psqlrc --quiet --set=ON_ERROR_STOP=1 >/dev/null
  then
    restore_rc=0
  else
    restore_rc=$?
    echo "[rollback] Database restore failed atomically; restore transaction was rolled back."
  fi

  rm -f "$restore_list"
  return "$restore_rc"
}

restore_pm2() {
  if [ -z "$PM2_DUMP_BACKUP" ] || [ ! -f "$PM2_DUMP_BACKUP" ]; then
    echo "[rollback] PM2 snapshot missing."
    return 1
  fi
  local pm2_home="${PM2_HOME:-$HOME/.pm2}"
  mkdir -p "$pm2_home"
  echo "[rollback] Restoring previous PM2 process definitions..."
  pm2 delete vandrouka-client vandrouka-server >/dev/null 2>&1 || true
  cp -a "$PM2_DUMP_BACKUP" "$pm2_home/dump.pm2"
  pm2 resurrect || return 1
  pm2 save || echo "[rollback] WARNING: the PM2 process list was not saved."
  wait_http "http://127.0.0.1:4000/api/health" 30 3 || return 1
  wait_http "http://127.0.0.1:3000/auth" 30 3 || return 1
}

rollback() {
  local reason="$1"
  set +e
  echo "[rollback] Candidate failed: $reason"
  pm2 delete vandrouka-client vandrouka-server >/dev/null 2>&1 || true

  local db_rc=0
  local pm2_rc=0
  if [ "$MUTATION_STARTED" -eq 1 ]; then
    restore_database || db_rc=$?
  fi
  restore_pm2 || pm2_rc=$?
  # A release that fails at its very end has already moved the link, and its folder is deleted next.
  if [ -n "$PREVIOUS_LINK" ]; then
    ln -sfn "$PREVIOUS_LINK" "$CURRENT_LINK"
  fi

  if [ "$db_rc" -eq 0 ] && [ "$pm2_rc" -eq 0 ]; then
    ROLLBACK_OK=1
    local active="$PREVIOUS_SHA"
    write_state "rolled_back" "$active" "$reason" 1
    echo "[rollback] Previous production version is healthy again."
  else
    write_state "failed" "" "rollback failed: $reason" 1
    echo "[rollback] ERROR: rollback incomplete (db=$db_rc pm2=$pm2_rc)."
  fi
  set -e
}

cleanup_failed_candidate() {
  set +e
  cd /
  if [ -n "$RELEASE_DIR" ] && [ -d "$RELEASE_DIR" ]; then
    git -C "$REPO_DIR" worktree remove --force "$RELEASE_DIR" >/dev/null 2>&1 || rm -rf "$RELEASE_DIR"
    git -C "$REPO_DIR" worktree prune >/dev/null 2>&1 || true
  fi
  set -e
}

# From here on nothing may interrupt the clean-up or the rollback: a half-done one leaves the site down.
begin_failure() {
  trap - ERR
  trap '' TERM INT HUP
  stop_watchdog
  FINISHED=1
}

on_error() {
  local rc="$1"
  local line="$2"
  # Subshells inherit the ERR trap. They only pass their failure on, the runner itself reacts once.
  if [ "$BASHPID" != "$$" ]; then
    exit "$rc"
  fi
  begin_failure
  local reason="${FAILURE_REASON:-deploy error rc=$rc line=$line}"
  if [ "$SWITCH_STARTED" -eq 0 ]; then
    echo "[deploy] Candidate rejected before production switch; current production was not touched."
    write_state "failed" "$PREVIOUS_SHA" "$reason" 1
    cleanup_failed_candidate
    exit "$rc"
  fi
  rollback "$reason"
  if [ "$ROLLBACK_OK" -eq 1 ]; then
    cleanup_failed_candidate
    exit "$rc"
  fi
  exit 99
}

on_signal() {
  local signal="$1"
  begin_failure
  local reason="deploy interrupted by $signal"
  if [ "$SWITCH_STARTED" -eq 0 ]; then
    write_state "failed" "$PREVIOUS_SHA" "$reason" 1
    cleanup_failed_candidate
    exit 130
  fi
  rollback "$reason"
  if [ "$ROLLBACK_OK" -eq 1 ]; then
    cleanup_failed_candidate
  fi
  exit 130
}

# `exit` does not raise ERR, so a refused release is reported here.
on_exit() {
  local rc="$1"
  printf '%s\n' "$rc" > "$EXIT_CODE_FILE"
  if [ "$rc" -ne 0 ] && [ "$FINISHED" -eq 0 ]; then
    on_error "$rc" exit
  fi
}

trap 'on_exit $?' EXIT
trap 'on_error $? $LINENO' ERR
trap 'on_signal TERM' TERM
trap 'on_signal INT' INT
trap 'on_signal HUP' HUP
start_watchdog "$TIME_LIMIT_S"

echo "[deploy] Starting transactional deploy run=$RUN_ID at $(date -Is)"
echo "[deploy] repo=$TARGET_REPO branch=$TARGET_BRANCH requested_ref=${TARGET_REF:-auto}"

if [ "$TARGET_REPO" != "$EXPECTED_REPO" ]; then
  refuse "repository refused: $TARGET_REPO"
fi
if [ "$TARGET_BRANCH" != "deploy" ]; then
  refuse "branch refused: $TARGET_BRANCH"
fi
if [ ! -d "$REPO_DIR/.git" ]; then
  refuse "$REPO_DIR is not a git repository"
fi
if [ ! -f "$SERVER_ENV_SOURCE" ]; then
  refuse "production server env missing: $SERVER_ENV_SOURCE"
fi
if [ ! -f "$CLIENT_ENV_SOURCE" ]; then
  refuse "production client env missing: $CLIENT_ENV_SOURCE"
fi

ensure_build_swap

# A release folder needs almost 3 GB on the disk that also holds the database.
FREE_MB="$(df --output=avail -m "$RELEASES_DIR" | tail -n 1 | tr -d ' ')"
if [ "$FREE_MB" -lt "$MIN_FREE_MB" ]; then
  refuse "only $FREE_MB MB are free on the disk of $RELEASES_DIR, a release needs $MIN_FREE_MB MB"
fi

echo "[deploy] Fetching deploy branch without modifying the active working tree..."
git -C "$REPO_DIR" fetch --prune origin deploy

if [ -n "$TARGET_REF" ]; then
  if ! [[ "$TARGET_REF" =~ ^[0-9a-fA-F]{40}$ ]]; then
    refuse "DEPLOY_REF must be a full 40-character commit SHA"
  fi
  git -C "$REPO_DIR" cat-file -e "${TARGET_REF}^{commit}"
  if ! git -C "$REPO_DIR" merge-base --is-ancestor "$TARGET_REF" origin/deploy; then
    refuse "requested SHA is not contained in origin/deploy"
  fi
  TARGET_SHA="$(git -C "$REPO_DIR" rev-parse "$TARGET_REF")"
else
  TARGET_SHA="$(git -C "$REPO_DIR" rev-parse origin/deploy)"
fi

RELEASE_DIR="$RELEASES_DIR/${TARGET_SHA:0:12}-$RUN_ID"
write_state "running" "$PREVIOUS_SHA" "preparing candidate" 0

echo "[deploy] Creating isolated release worktree: $RELEASE_DIR"
git -C "$REPO_DIR" worktree prune
git -C "$REPO_DIR" worktree add --detach "$RELEASE_DIR" "$TARGET_SHA"

ln -s "$SERVER_ENV_SOURCE" "$RELEASE_DIR/server/.env"
if [ -d "$SHARED_SERVER_DIR/uploads" ]; then
  ln -s "$SHARED_SERVER_DIR/uploads" "$RELEASE_DIR/server/uploads"
else
  mkdir -p "$SHARED_SERVER_DIR/uploads"
  ln -s "$SHARED_SERVER_DIR/uploads" "$RELEASE_DIR/server/uploads"
fi
ln -s "$CLIENT_ENV_SOURCE" "$RELEASE_DIR/client/.env.local"

echo "[deploy] Candidate SHA: $TARGET_SHA"
echo "[deploy] Building candidate while the current production version stays online..."

cd "$RELEASE_DIR/server"
npm ci --prefer-offline --include=dev
npm run type-check
npm run build

cd "$RELEASE_DIR/client"
npm ci --prefer-offline --include=dev
npm run type-check
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=2560}"
export NEXT_TELEMETRY_DISABLED=1
npx next build --no-lint
if [ ! -f .next/BUILD_ID ]; then
  echo "[deploy] ERROR: candidate client build has no .next/BUILD_ID"
  exit 1
fi
# The compiler cache is more than 1 GB and only serves the next build in the same folder.
rm -rf .next/cache/webpack

echo "[deploy] Running production static QA shipped with the candidate..."
cd "$RELEASE_DIR"
node qa/run-production-static.mjs

echo "[deploy] Preflight 2365 catalog source texts BEFORE any production downtime..."
cd "$RELEASE_DIR/server"
NODE_ENV=production APP_ENV=production node --env-file="$SERVER_ENV_SOURCE" scripts/preflightCatalogTranslations2365.mjs

write_state "running" "$PREVIOUS_SHA" "candidate built; entering transactional switch" 0

echo "[deploy] Loading DATABASE_URL from production server environment..."
DATABASE_URL="$(node --env-file="$SERVER_ENV_SOURCE" -e 'process.stdout.write(process.env.DATABASE_URL || "")')"
if [ -z "$DATABASE_URL" ]; then
  echo "[deploy] ERROR: DATABASE_URL is missing from $SERVER_ENV_SOURCE"
  exit 1
fi
export DATABASE_URL

echo "[deploy] Saving current PM2 definitions for automatic rollback..."
pm2 save
PM2_HOME_EFFECTIVE="${PM2_HOME:-$HOME/.pm2}"
PM2_DUMP_BACKUP="$STATE_DIR/pm2-before-$RUN_ID.json"
cp -a "$PM2_HOME_EFFECTIVE/dump.pm2" "$PM2_DUMP_BACKUP"
chmod 600 "$PM2_DUMP_BACKUP"

echo "[deploy] Stopping production only after the candidate has built successfully..."
SWITCH_STARTED=1
# A slow build must not leave the switch without time.
if [ $((TIME_LIMIT_S - SECONDS)) -lt "$MIN_SWITCH_TIME_S" ]; then
  start_watchdog $((SECONDS + MIN_SWITCH_TIME_S))
fi
pm2 stop vandrouka-client vandrouka-server >/dev/null 2>&1 || true

cd "$RELEASE_DIR/server"
echo "[deploy] Creating pre-migration database backup while writes are stopped..."
BACKUP_BEFORE="$(ls -1t "$BACKUP_DIR"/*.dump 2>/dev/null | head -1 || true)"
# A rollback restores exactly this dump, so it holds the data of every table, whatever the daily copy leaves out.
NODE_ENV=production APP_ENV=production DB_BACKUP_DIR="$BACKUP_DIR" DB_BACKUP_EXCLUDE_TABLE_DATA="" npm run backup:db
DB_BACKUP="$(ls -1t "$BACKUP_DIR"/*.dump 2>/dev/null | head -1 || true)"
if [ -z "$DB_BACKUP" ] || [ ! -f "$DB_BACKUP" ] || [ "$DB_BACKUP" = "$BACKUP_BEFORE" ]; then
  echo "[deploy] ERROR: a fresh database backup was not created"
  false
fi

echo "[deploy] Validating pre-migration database snapshot..."
if ! validate_database_backup "$DB_BACKUP" "$DATABASE_URL"; then
  echo "[deploy] ERROR: pre-migration database snapshot validation failed"
  false
fi

MUTATION_STARTED=1

echo "[deploy] Applying server SQL migrations..."
NODE_ENV=production APP_ENV=production npm run migrate

echo "[deploy] Checking legacy customer137-v3 marker (informational only)..."
if NODE_ENV=production APP_ENV=production npm run catalog:release:customer137-v3:status; then
  echo "[deploy] customer137-v3 marker is present."
else
  CUSTOMER137_STATUS=$?

  if [ "$CUSTOMER137_STATUS" -eq 20 ]; then
    echo "[deploy] customer137-v3 is not applied in the current catalog; obsolete one-shot release is intentionally skipped."
  else
    echo "[deploy] ERROR: customer137-v3 status check failed with code $CUSTOMER137_STATUS"
    false
  fi
fi

cd "$RELEASE_DIR/client"

run_client_production() {
  node --env-file="$CLIENT_ENV_SOURCE" - "$@" <<'NODE'
const { spawnSync } = require("node:child_process");

const args = process.argv.slice(2);
const command = args.shift();

if (!command) {
  process.exit(64);
}

const result = spawnSync(
  command,
  args,
  {
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_ENV: "production",
    },
  },
);

process.exit(
  typeof result.status === "number"
    ? result.status
    : 1,
);
NODE
}

echo "[deploy] Applying Payload migrations and canonical CMS sync..."
run_client_production npm run payload:prepare-production
run_client_production npm run payload:migrate
run_client_production npm run payload:verify-schema
run_client_production npm run admin:migrate-content
run_client_production npm run admin:sync-site-content
run_client_production npm run cms:sync-events-document

# PM2 stores the environment of `pm2 start` and repeats it at every restart, where it wins over the env
# files. Only what is not a setting goes in, the rest is read from the files when a process starts.
RUNTIME_ENV=(PATH HOME USER LOGNAME SHELL PWD LANG 'LC_*' TZ PM2_HOME NODE_ENV APP_ENV PORT)
CLIENT_RUNTIME_ENV=("${RUNTIME_ENV[@]}")
CLIENT_DATABASE_URL="$(env -u DATABASE_URL node --env-file="$CLIENT_ENV_SOURCE" -e 'process.stdout.write(process.env.DATABASE_URL || "")')"
if [ "$CLIENT_DATABASE_URL" != "$DATABASE_URL" ]; then
  echo "[deploy] WARNING: DATABASE_URL of $CLIENT_ENV_SOURCE differs from the server. The client keeps the server value until the next release."
  CLIENT_RUNTIME_ENV+=(DATABASE_URL)
fi

echo "[deploy] Starting candidate release under PM2..."
pm2 delete vandrouka-client vandrouka-server >/dev/null 2>&1 || true
cd "$RELEASE_DIR/server"
(
  keep_only_env "${RUNTIME_ENV[@]}"
  NODE_ENV=production APP_ENV=production pm2 start dist/index.js \
    --name vandrouka-server \
    --cwd "$RELEASE_DIR/server" \
    --max-memory-restart 450M \
    --time
)

cd "$RELEASE_DIR/client"
(
  keep_only_env "${CLIENT_RUNTIME_ENV[@]}"
  NODE_ENV=production PORT=3000 pm2 start npm \
    --name vandrouka-client \
    --cwd "$RELEASE_DIR/client" \
    -- start
)

wait_http "http://127.0.0.1:4000/api/health" 40 3
wait_http "http://127.0.0.1:3000/auth" 40 3
wait_http "${PUBLIC_URL%/}/api/health" 20 3

SERVER_CWD="$(pm2 jlist | node -e '
let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const a=JSON.parse(s);const p=a.find(x=>x.name==="vandrouka-server");process.stdout.write(p?.pm2_env?.pm_cwd||"")})')"
CLIENT_CWD="$(pm2 jlist | node -e '
let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const a=JSON.parse(s);const p=a.find(x=>x.name==="vandrouka-client");process.stdout.write(p?.pm2_env?.pm_cwd||"")})')"
if [ "$SERVER_CWD" != "$RELEASE_DIR/server" ] || [ "$CLIENT_CWD" != "$RELEASE_DIR/client" ]; then
  echo "[deploy] ERROR: PM2 is not running the candidate release"
  false
fi

pm2 save
ln -sfn "$RELEASE_DIR" "$CURRENT_LINK"
printf '%s\n' "$TARGET_SHA" > "$LAST_GOOD_FILE"
chmod 600 "$LAST_GOOD_FILE"

# Promote the deploy runner only after the release itself is healthy. A broken
# candidate can therefore never replace the last-known-good deployment engine.
if [ -f "$RELEASE_DIR/deploy.sh" ]; then
  install -m 700 "$RELEASE_DIR/deploy.sh" "$STATE_DIR/deploy-runner.sh.new"
  mv -f "$STATE_DIR/deploy-runner.sh.new" "$STATE_DIR/deploy-runner.sh"
fi

write_state "success" "$TARGET_SHA" "candidate healthy" 1
MUTATION_STARTED=0
FINISHED=1
stop_watchdog
trap - ERR TERM INT HUP

echo "[deploy] SUCCESS target=$TARGET_SHA release=$RELEASE_DIR"
echo "[deploy] Last-known-good marker updated: $LAST_GOOD_FILE"

echo "[deploy] Keeping the newest five release worktrees and pruning older inactive ones..."
mapfile -t release_dirs < <(find "$RELEASES_DIR" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' | sort -nr | awk 'NR>5 {sub(/^[^ ]+ /, ""); print}')
for old_dir in "${release_dirs[@]}"; do
  if [ "$old_dir" = "$RELEASE_DIR" ]; then
    continue
  fi
  git -C "$REPO_DIR" worktree remove --force "$old_dir" >/dev/null 2>&1 || rm -rf "$old_dir"
done
git -C "$REPO_DIR" worktree prune

echo "[deploy] Done at $(date -Is)"
