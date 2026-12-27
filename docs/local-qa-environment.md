# Local QA environment

The local QA stack is isolated from developer and production data. It uses PostgreSQL `vandrouka_qa` with user `vandrouka_qa` on `127.0.0.1:55432`, Express on `4100`, Next.js on `3100`, and recorded HTTP/SMTP fakes on `4200`/`4125`.

If Windows reserves the default PostgreSQL port, set `QA_DB_PORT` to another unprivileged localhost port before running QA commands. The generated runtime URL, Docker binding, safety checks, and status output use the same override; for example, PowerShell can use `$env:QA_DB_PORT='56432'`.

## Prerequisites

- Node.js 20 or newer and npm;
- Docker Engine with Docker Compose, or a local PostgreSQL 16 with pgvector (see `--external-db`);
- installed project dependencies in the root, `client`, and `server`;
- Playwright browsers for E2E: `npx playwright install chromium firefox webkit`.

No checked-in environment file is used. The first start generates runtime-only credentials in ignored `qa/.runtime/runtime-env.json`. Commands print account aliases and local URLs only, never passwords, tokens, or database credentials.

## One copyable gate

```powershell
npm run qa:static
npm run qa:env:up -- --production
npm run qa:env:status
npm run qa:db
npm run qa:smoke
npm run qa:api
npm run qa:budget
npm run qa:e2e
npm run qa:artifacts:check
npm run qa:env:down
```

`qa:static` builds the client into the folder from which the platform serves its pages, so it comes first and refuses to start while the platform runs. `npm run qa:release` runs the same suites in this order.

`qa:env:up` checks Node/npm/Docker/PostgreSQL readiness, creates the dedicated Compose database, applies all Express and Payload migrations, seeds deterministic fixtures, starts all local services, warms important Next routes, and waits for readiness. It can be run repeatedly.

`npm run qa:env:up -- --production` builds both applications and serves the builds, as production does. CI uses this mode, and browser results are only comparable in it. A running stack is stopped before the build and starts again with the new code.

`--external-db` uses a PostgreSQL that already listens on `QA_DB_PORT` and holds the user and database `vandrouka_qa`, instead of Docker. Pass it to `status` and `down` as well.

`qa:fixtures` is also idempotent and rejects duplicate semantic aliases.

`qa:env:down` stops processes and containers but preserves `vandrouka_qa_pg_data`. It stops only processes whose command line is a service of this checkout. To intentionally remove the QA database volume and regenerated runtime credentials, use:

```powershell
npm run qa:env:down -- --destroy-data
```

The destructive flag is bounded to the fixed Compose volume and `qa/.runtime` directory. It never targets repository files or another PostgreSQL instance.

## Fixture aliases

Accounts: `organizer-a`, `organizer-b`, `member`, `outsider`, `curator`, `unverified`, `locked`, and `payload-admin`. The browser without a session is the anonymous fixture.

Trips: `personal-trip`, `group-trip`, and `multi-day-trip`. The group trip includes a foreign departure/transit point and Belarus-only tourist POIs, plus route, calendar, budget, chat, and task rows.

Other stable aliases include four Belarus POI categories, `active-trip-invite`, `expired-trip-invite`, `invalid-share-token`, `stale-share-token`, `notification-24h`, and `notification-1h`. Supplier/event aliases are listed as deferred in the seed manifest until package 07 introduces their tables.

## Recorded providers and realtime

- SMTP records only recipient, a semantic subject marker, and whether a localhost link exists; it never stores the verification token or message body.
- Push records alias and translation/message key.
- The OpenRouter fake returns deterministic chat and 1536-dimension embedding contracts through an `APP_ENV=qa` loopback-only endpoint override and a non-secret fixture token. Provider credentials (OpenRouter, Google/Gmail, Resend, Yandex, Tavily, Geoapify, photo services, WebPay, PostHog) and any other key, secret or token of the shell or an `.env` file are blanked or replaced in QA child processes; only [`QA_REAL_*` variables](#real-providers) change that.
- Nominatim calls use a recorded Minsk result with Belarus-valid coordinates.
- Smoke QA logs in two fixture users and waits for a WebSocket broadcast by event condition with a bounded timeout, not an arbitrary sleep.
- `APP_ENV=qa` plus `QA_DISABLE_EXTERNAL_STARTUP_TASKS=true` disables only startup RAG indexing, legacy developer-user seeding, and catalog-photo network synchronization. `NEXT_PUBLIC_QA_MODE=true` makes anonymous dashboard checks use an in-memory guest instead of the hardcoded legacy dev login. Production and ordinary development behavior are unchanged.

## Real providers

`npm run qa:alesya` and `npm run qa:providers` check real services and may cost money. Give the keys to the command that starts the stack and to the suite, as `QA_REAL_*` variables of the shell. Use separate test keys with a spending limit, never the keys of production. The variables are never written to a file, and an ordinary `OPENROUTER_API_KEY` of the shell changes nothing.

| Variable | What it switches on |
|---|---|
| `QA_REAL_OPENROUTER_API_KEY` | Alesya answers with the real model |
| `QA_REAL_YANDEX_RASP_API_KEY` | Yandex stations and schedules |
| `QA_REAL_AUTH_GOOGLE_ID`, `QA_REAL_AUTH_GOOGLE_SECRET` | Google sign-in |
| `QA_REAL_SMTP_HOST`, `QA_REAL_SMTP_USER`, `QA_REAL_SMTP_PASS`, `QA_REAL_EMAIL_FROM`; `QA_REAL_SMTP_PORT` and `QA_REAL_SMTP_SECURE` when they differ from 587 and `false` | Letters leave the machine. `QA_TEST_EMAIL` names the one mailbox of your own that receives a letter |

```bash
npm run qa:env:down
export QA_REAL_OPENROUTER_API_KEY=...
npm run qa:env:up
npm run qa:alesya
npm run qa:env:down
```

A check without its key prints `SKIPPED` with the missing variable. Exit codes: 0 everything was checked, 1 a check failed, 2 something was skipped. Restart the stack without the variables before you run the other suites: they expect the recorded services.

## Safety and artifacts

Database and service guards execute before connection or process startup. Database URLs must use a loopback host and both database/user names must contain a `qa` segment. Known production host/domain/path markers are rejected.

Every suite writes to `qa/artifacts/<suite>-<UTC>/`. Reports contain `summary.json`, `summary.md`, git SHA, environment versions, and explicit skip reasons. Smoke additionally copies the seed manifest and sanitized service logs. Playwright retains screenshots, videos, and traces only for failures.

Run `npm run qa:artifacts:check` before sharing artifacts. It scans text, HAR files, and entries inside trace ZIPs for passwords, tokens, cookies, private keys, database credentials, and non-fixture email addresses. QA account addresses use the reserved `.test` domain.

To verify the production guard without using a real address or credential:

```powershell
$env:QA_DATABASE_URL='postgresql://production_user:unsafe@203.0.113.10:5432/vandrouka'
npm run qa:env:status
Remove-Item Env:QA_DATABASE_URL
```

The command must fail before Docker or PostgreSQL access because the host is not loopback and the user/database names are not QA names.
