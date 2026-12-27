# Tests and release checks

Tests start the code or the platform and check what it does. Scripts that search the sources for strings are not tests: do not add them.

A server test that changes a database imports `./qaDatabase.js` first. It ends the test unless `DATABASE_URL` names a local QA database.

## Suites

| Command | What it covers | Needs |
|---|---|---|
| `npm run qa:gate` | Facts about the release: deploy scripts, migration order, dictionaries, approved translations and event source. The production runner starts it before it switches versions. | nothing |
| `npm --prefix server test` | Contracts without a database: catalog, planner, budget, transport, groups, routes, e-mail providers, model provider, importer, database backup | nothing |
| `npm --prefix client test` | Interface texts in four languages, Alesya rules, analytics privacy, planner, trip list, trip wizard, events, catalog photos, admin panel, transport links | nothing |
| `npm run qa:db` | Creates an empty database, applies all migrations and reference data, then checks migrations in production mode (empty database, cut-off installation, old copy with UUID user ids), the background worker, errors, accounts, login limits, transactions, billing, exchange rates, reminders, group life cycle, admin changes and catalog | QA stack |
| `npm run qa:deploy` | A release with the real `deploy.sh` and deploy endpoint under a real PM2: switch, rollback with the database, lost terminal, time limit, refusals | QA database, `npm install --global pm2`, free ports 3000 and 4000, Linux |
| `npm run qa:api` | API of the running platform for organizer, member, outsider, guest and administrator | QA stack |
| `npm run qa:e2e -- --project=chromium-1440` | Browser scenarios on desktop, tablet and phone sizes | QA stack, Playwright |
| `npm run qa:bundle` | First-load JavaScript of every page against its limit | client build |
| `npm run qa:smoke` | Sign-in, letters, model and geocoder calls as the recorded services received them, reminders and WebSocket of the QA stack | QA stack |
| `npm run qa:budget` | Per-person budget permissions | QA stack |
| `npm run qa:catalog` | Catalog filters, hidden places, ratings and photo rights | QA stack, `npm run qa:catalog:fixtures` |
| `npm run qa:alesya`, `npm run qa:providers` | Answers of the real model and real providers. Without a key a check prints `SKIPPED` and the suite ends with code 2 | [keys of your own](local-qa-environment.md#real-providers) |

The QA stack is described in [local-qa-environment.md](local-qa-environment.md). `npm run qa:static` runs the checks without a stack one after another and writes a report to `qa/artifacts`.

## On GitHub

`.github/workflows/checks.yml` runs types, lint, unit tests, database, API and browser tests and the release rehearsal for every branch and pull request. `.github/workflows/deploy.yml` runs all of it again on the exact commit, builds it and only then deploys. Logs, screenshots and traces of a failed run are attached to it for seven days.

## Which suites to run while you work

- Routes, middleware, accounts, budget, calendar, migrations: `npm --prefix server test`, `npm run qa:db`, `npm run qa:api`.
- Catalog, photos, events: the same, plus `npm --prefix server run catalog:validate`. Blocking findings in `catalog-quality.json` must be zero.
- Screens: `npm --prefix client test`, the browser scenarios of that screen (`npm run qa:e2e -- --project=chromium-1440 --grep "guest planner"`), `npm run qa:bundle`.
- Alesya: `npm --prefix client run test:alesya` and `npm run qa:alesya` with a real key.

Sizes to look at by hand: 1440x900, 1024x768, 390x844, 360x800. Languages: Russian and English, and a look at Belarusian and Chinese. For chat and invitations use two browsers.

## Release gate

- P0, a security breach, data loss or an outage, blocks a release.
- P1, a broken sign-in, onboarding, trip, invitation, route, Alesya, chat or mobile core flow, blocks a release.
- P2 and P3 need an owner and a date.
- Card payment is not available until the WebPay contract is in place.

`npm run qa:release` runs the static checks, starts the QA stack from the builds, runs the database, smoke, API, budget and browser suites (all browsers), Alesya and the providers, and stops the stack. Stop a running platform first. Without provider keys it names Alesya and the providers as skipped: they are not checked then. With `QA_REAL_*` keys these two run on a stack of their own: the other suites create many accounts, and their letters and questions would go to the real services. Suites that change data must never target production. `next build` and a running `next dev` share `client/.next`, so do not run them at the same time.
