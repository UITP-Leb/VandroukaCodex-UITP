# Production deployment runbook

Read this only for an explicitly authorized release. A push to branch `deploy` releases to https://beltripplanner.com.

## How a release works

1. GitHub Actions (`.github/workflows/deploy.yml`) checks types, tests, builds and the release gate of the exact commit, and runs the database, API and browser suites of `checks.yml` on it. Nothing is released before all of them are green.
2. It calls `POST /remote-api/deploy` with the full commit SHA. The server accepts only the configured repository, branch `deploy` and the bearer token, and refuses a second release while one runs.
3. The runner leaves the process tree of the server and of the terminal, so neither `pm2 stop` nor a lost SSH connection ends it. It refuses to start with less than 3 GB of free disk (`DEPLOY_MIN_FREE_MB`). It builds the commit in its own folder while the current version stays online: `npm ci`, types and builds for `server/` and `client/`, then `node qa/run-production-static.mjs`, then the preflight of catalog translations.
4. It stops PM2, creates and validates a fresh dump of every table, applies the SQL and Payload migrations, syncs site content and events, and starts the new version.
5. It checks `/api/health` and `/auth`. If anything fails after the stop, it restores the dump and the previous PM2 processes, checks both addresses again and reports `rolled_back`. The restore replaces everything in the schemas `public` and `cms`, so tables of the failed release disappear, and first ends the other sessions of its database user. `failed` after the stop means that the rollback did not bring the site back: look at the server at once.
6. GitHub Actions waits for the result and turns red unless this exact commit is active.

The runner is a copy of `deploy.sh` from the last healthy release. A change in `deploy.sh` therefore takes effect one release later.

A release has 30 minutes (`DEPLOY_TIMEOUT_MS`), and the part after the stop always has at least 15. A rollback has no limit and ignores signals. To stop a release by hand, send `kill -TERM` to the process `deploy-runner.sh --detached`. When the command that is running has ended, the release is refused, or rolled back if the site was already stopped.

PM2 gets no settings from the runner. Both processes read them from the env files when they start, so after a change in a file `pm2 restart vandrouka-server vandrouka-client` is enough. Only `NEXT_PUBLIC_` values are part of the build and need a release. `DATABASE_URL` must be the same in both files. If they differ, the runner prints a warning and gives the client the value of the server, which then stays until the next release.

## Places on the server

| Path | Purpose |
|---|---|
| `/var/www/vandrouka-git` | Git checkout, `client/.env.local` |
| `/var/www/vandrouka-releases/` | One folder per release, the newest five are kept |
| `/var/www/vandrouka-current` | Link to the active release |
| `/var/www/vandrouka/server` | Server environment `.env.production` and uploads |
| `/var/lib/vandrouka-deploy/` | Runner, `status.json`, `last-good-sha`, `deploy.log` |
| `/var/backups/vandrouka/postgres/` | Database dumps |

PM2 runs `vandrouka-client` on `127.0.0.1:3000` and `vandrouka-server` on `127.0.0.1:4000`; visitors reach both through nginx only. The site is started with the name `localhost`, always read as IPv4: with the number in its place, Next.js would take the rewritten address of the admin sign-in page for another site. The server starts the background worker as a child process, so two `node` processes belong to it. `BACKGROUND_WORKER=external` together with `npm run start:worker` runs the worker under PM2 instead.

## Before a release

- The checks of the branch are green and the commit is based on the latest `origin/deploy`.
- `client` and `server` are released together, as the runner does.
- `SERVICE_TOKEN` has the same value for both. It signs the visitor address for the login limits. With different values all visitors share one limit.
- nginx passes `X-Real-IP $remote_addr` to the site. Without it the login limits count all visitors as one.
- The `proxy_pass` addresses of nginx are `127.0.0.1:3000` and `127.0.0.1:4000`, and the firewall admits only SSH, 80 and 443. When nginx runs on another machine or in a container, set `LISTEN_HOST` of the server and the `-H` value in the `start` script of the client.
- `PUBLIC_APP_URL` of the server is the public HTTPS address. Links in e-mails are built from it.
- `ADMIN_ALLOWED_IPS` of the client is set, otherwise the admin panel stays closed.
- nginx accepts 85 MB under `/api/admin/content/` ([admin panel](admin-payload-deployment.md)), otherwise it refuses large pictures and videos itself.
- `SUPPORT_EMAIL` of the server names a mailbox that somebody reads. `SMTP_SOCKET_TIMEOUT_MS`, when the file has it, is `10000`.
- A recent dump and a copy of the uploads exist outside the server.

## After a release

```bash
pm2 list
pm2 logs vandrouka-server --lines 100 --nostream
pm2 logs vandrouka-client --lines 100 --nostream
nginx -t
curl -fsS https://beltripplanner.com/api/health
curl -I https://beltripplanner.com/en/auth
```

Look at the restart count again after a minute. The server log must show that the worker finished its database step. Open the site, sign in, open a trip with its route and chat.

Status and log without SSH, with the deploy token: `GET /remote-api/deploy/status`, `GET /remote-api/deploy/log`.

## Set up a server for automatic releases

```bash
cd /var/www/vandrouka-git
git fetch origin deploy && git checkout deploy && git pull --ff-only origin deploy
bash scripts/bootstrap-autodeploy-vps.sh --rotate-secret --deploy-now
```

The release goes on when the connection is lost. Its log is `/var/lib/vandrouka-deploy/deploy.log`.

Do the same once, without `--rotate-secret`, on a server whose runner is older: `grep -c -e --detached /var/lib/vandrouka-deploy/deploy-runner.sh` prints `0`. Such a runner is stopped by its own `pm2 stop` when GitHub starts it.

The script writes its settings to `/var/www/vandrouka/server/.env.production`, creates a token when that file has none, and ends with a check that the running server uses it.

Then set two GitHub Actions secrets: `VANDROUKA_DEPLOY_TOKEN` with the value of `/root/.vandrouka_deploy_secret`, and `VANDROUKA_PUBLIC_URL` with `https://beltripplanner.com`. After a rotation update the secret in GitHub as well.

Install the daily database backup. The timer uses `/var/www/vandrouka-current`, so it needs one finished release:

```bash
bash /var/www/vandrouka-current/scripts/install-db-backup-timer.sh
```

Run it again when a release changes `ops/systemd/`. The copy reads the settings file of the server and leaves out the data of the knowledge index, which the worker builds again. A failed copy sends a letter to `SUPPORT_EMAIL`. Look at the age of the newest copy now and then:

```bash
systemctl list-timers vandrouka-db-backup.timer
ls -lt /var/backups/vandrouka/postgres | head -4
```

The server accepts releases of one repository, `DEPLOY_EXPECTED_REPO` in its environment file. To move to another repository, change the origin of the checkout and name the new one once:

```bash
git -C /var/www/vandrouka-git remote set-url origin git@github.com:OWNER/NAME.git
DEPLOY_EXPECTED_REPO=OWNER/NAME bash /var/www/vandrouka-git/scripts/bootstrap-autodeploy-vps.sh
```

The new repository needs the branch `deploy` and both secrets.

From Windows, `.\scripts\publish-production.ps1 "fix: describe the change"` runs the checks, commits and pushes `deploy`.

## Release the official catalog and the event source

Needs a verified dump. After a normal release:

```bash
cd /var/www/vandrouka-current
CONFIRM_DB_BACKUP=1 PUBLIC_URL=https://beltripplanner.com bash scripts/release-official-content.sh
```

It imports the curated Belarus.by registry, takes only photos with approved rights, refuses partial publication, rebuilds the knowledge of Alesya, syncs the 179 source events and checks the public pages. Exit code 3 means that content waits for review: the release of content is then not complete.

## Never

- Commit `.env` files, tokens or dumps.
- Force-push `deploy`, or build inside the active release folder.
- Switch off the token check of the deploy endpoint to work around a wrong secret. Rotate the secret.
