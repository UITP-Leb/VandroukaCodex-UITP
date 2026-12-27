# Load testing

Run load tests against a staging or local installation. There is no default address: name the site in `APP_URL` and the API in `BACKEND_URL`. The scripts refuse the production site and any server whose `/api/health` reports the environment `production`. A staging copy that runs in production mode needs `QA_LOAD_ALLOW_PROD=YES`. Before the load every address is asked once, and a wrong one is named. The examples use the ports of a local installation; the [QA stack](local-qa-environment.md) listens on 3100 and 4100. A run on the same laptop as the platform measures the laptop as well. k6 must be installed; `node qa/load/node-load-500.mjs` is a rough replacement without it.

## Reading, up to 500 users

```bash
APP_URL=http://127.0.0.1:3000 BACKEND_URL=http://127.0.0.1:4000 MAX_USERS=500 bash qa/load/run-500-users.sh
```

On Windows use `qa/load/run-500-users.ps1 -AppUrl http://127.0.0.1:3000 -BackendUrl http://127.0.0.1:4000 -Users 500`. The load grows through 5, 20 and 50 percent, holds for five minutes and falls. It creates no accounts and sends no mail. `WS_USERS=100` adds chat connections. `AUTH_USERS_FILE` adds signed-in traffic, the format is in `qa/load/auth-users.example.json`. `bash qa/load/watch-vps.sh` prints the state of the server meanwhile.

Limits: checks above 99%, failed requests below 1%, answers 5xx below 0.5%, p95 below 2 s, p99 below 5 s, public API p95 below 1.5 s.

`qa/load/k6-public-api-diagnostic.js` and `qa/load/k6-frontend-diagnostic.js` measure single endpoints and pages. They take the same addresses.

## Writing with many accounts

Creates temporary accounts `@loadtest.invalid` in groups of five and lets them write messages, reactions, votes and tasks. Provisioning and the writing script need `QA_LOAD_CONFIRM=YES` and refuse production.

```bash
cd server
QA_LOAD_CONFIRM=YES node scripts/qa-provision-multiuser.mjs --users=500 --group-size=5 --out=../qa/load/auth-users.multi.local.json
node scripts/qa-refresh-load-tokens.mjs --file=../qa/load/auth-users.multi.local.json   # before every run
cd ..
QA_LOAD_CONFIRM=YES BACKEND_URL=http://localhost:4000 AUTH_USERS_FILE=./auth-users.multi.local.json USERS=100 HOLD=3m k6 run qa/load/k6-multiuser-write.js
BACKEND_URL=http://localhost:4000 AUTH_USERS_FILE=./auth-users.multi.local.json USERS=100 k6 run qa/load/k6-multiuser-ws.js
cd server
QA_LOAD_CONFIRM=YES node scripts/qa-cleanup-multiuser.mjs --file=../qa/load/auth-users.multi.local.json
```

Go from 100 to 250 to 500 users and clean up only after the last run. The accounts file holds access tokens: never commit or share it.

Limits: checks above 99%, failed writes below 1%, write p95 below 1 s, p99 below 2.5 s.
