/**
 * Rehearsal of a release: the real deploy.sh and the real deploy endpoint under a real PM2, with a copy
 * of the QA database. Git repository, server and client are small stand-ins in a temporary folder, so
 * one release takes seconds. Needs `pm2` in PATH, the QA database and the free ports 3000 and 4000.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { loadRuntimeEnv, repoRoot } from "./env/runtime.mjs";
import { assertQaDatabaseUrl } from "./env/safety.mjs";

const runtime = loadRuntimeEnv(true);
const database = "vandrouka_deploy_qa";
const target = new URL(runtime.QA_DATABASE_URL);
target.pathname = `/${database}`;
const databaseUrl = target.toString();
assertQaDatabaseUrl(databaseUrl);

const root = fs.mkdtempSync(path.join(os.tmpdir(), "vandrouka-deploy-qa-"));
const at = (...parts) => path.join(root, ...parts);
const origin = at("origin");
const state = at("state");
const releases = at("releases");
const runner = path.join(state, "deploy-runner.sh");
const statusFile = path.join(state, "status.json");
const logFile = path.join(state, "deploy.log");
const serverEnv = at("shared/server/.env.production");
const clientEnv = at("checkout/client/.env.local");
const token = "rehearsal-token";
const tsx = path.join(repoRoot, "server/node_modules/tsx/dist");

function write(file, content, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  if (mode) fs.chmodSync(file, mode);
}
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"], ...options });
const git = (...args) => run("git", ["-c", "user.name=qa", "-c", "user.email=qa@example.test", "-C", origin, ...args]).trim();
const sql = (text) => run("psql", [databaseUrl, "-XAtqv", "ON_ERROR_STOP=1", "-c", text]).trim();
// The dump of the same schema always reads the same, apart from the random \restrict key.
const schema = () => run("pg_dump", ["--schema-only", "--no-owner", databaseUrl], { maxBuffer: 1 << 28 }).replace(/^\\(un)?restrict .*$/gm, "");
const status = () => { try { return JSON.parse(fs.readFileSync(statusFile, "utf8")); } catch { return {}; } };
const log = () => { try { return fs.readFileSync(logFile, "utf8"); } catch { return ""; } };
const releaseFolders = () => fs.readdirSync(releases);

async function until(what, condition, seconds = 90) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    const value = await condition();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out: ${what}`);
}

/** What the running server says about itself, null while it does not answer. */
const about = (port = 4000) => fetch(`http://127.0.0.1:${port}/about`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).catch(() => null);

const settings = (changes = {}) => write(serverEnv, Object.entries({
  DATABASE_URL: databaseUrl,
  JWT_SECRET: "first-secret",
  DEPLOY_SECRET: token,
  DEPLOY_EXPECTED_REPO: "example/platform",
  DEPLOY_DIR: at("checkout"),
  DEPLOY_STATE_DIR: state,
  DEPLOY_RELEASES_DIR: releases,
  DEPLOY_SHARED_SERVER_DIR: at("shared/server"),
  DEPLOY_CURRENT_LINK: at("current"),
  DEPLOY_CLIENT_ENV_SOURCE: clientEnv,
  DEPLOY_BACKUP_DIR: at("backups"),
  // Settings of the daily copy. The dump of a release goes to its own folder and holds every table.
  DB_BACKUP_DIR: at("daily"),
  DB_BACKUP_EXCLUDE_TABLE_DATA: "public.knowledge_chunks",
  DEPLOY_MIN_FREE_MB: "1",
  PUBLIC_URL: "http://127.0.0.1:3000",
  ...changes,
}).map(([key, value]) => `${key}=${value}\n`).join(""));

// Commands of the server that a rehearsal must not touch, and a short pause between health checks.
const user = decodeURIComponent(target.username);
write(at("bin/sudo"), `#!/bin/bash\nshift 2\nexec env PGHOST=${target.hostname} PGPORT=${target.port} PGUSER=${user} PGPASSWORD='${decodeURIComponent(target.password)}' "$@"\n`, 0o755);
write(at("bin/swapon"), "#!/bin/bash\necho /swapfile2\n", 0o755);
write(at("bin/sleep"), "#!/bin/bash\nexec /bin/sleep 0.2\n", 0o755);
const env = {
  PATH: `${at("bin")}:${process.env.PATH}`, HOME: at("home"), PM2_HOME: at("pm2"), LANG: "C.UTF-8", TMPDIR: root,
  npm_config_cache: at("npm"), npm_config_update_notifier: "false", npm_config_audit: "false", npm_config_fund: "false",
};
fs.mkdirSync(env.HOME);

/** The deploy branch: every script that the runner starts, with the behaviour named in release.json. */
function writeCandidate() {
  const server = `
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { register } from ${JSON.stringify(path.join(tsx, "esm/api/index.mjs"))};
const { healthy, version } = JSON.parse(fs.readFileSync("../release.json", "utf8"));
process.loadEnvFile(".env");
register();
const { deployRouter } = await import(${JSON.stringify(path.join(repoRoot, "server/src/routes/deploy.ts"))});
const express = createRequire(${JSON.stringify(path.join(repoRoot, "server/package.json"))})("express");
const app = express();
app.use(express.json());
app.use("/api", deployRouter);
app.get("/api/health", (_req, res) => res.sendStatus(healthy ? 200 : 500));
app.get("/about", (_req, res) => res.json({ version, env: process.env }));
http.createServer(app).listen(4000, "127.0.0.1");
`;
  const client = `
import fs from "node:fs";
import http from "node:http";
const { version } = JSON.parse(fs.readFileSync("../release.json", "utf8"));
process.loadEnvFile(".env.local");
http.createServer((req, res) => res.end(req.url === "/about" ? JSON.stringify({ version, env: process.env }) : "ok")).listen(Number(process.env.PORT), "127.0.0.1");
`;
  const compiler = { name: "compiler", version: "1.0.0", bin: { compile: "compile.js" } };
  const nothing = "node -e 0";
  const packages = {
    server: {
      build: nothing,
      migrate: "node migrate.mjs",
      "backup:db": `node --import ${tsx}/loader.mjs ${repoRoot}/server/scripts/backupDatabase.ts`,
      "catalog:release:customer137-v3:status": nothing,
    },
    client: Object.fromEntries([
      "payload:prepare-production", "payload:migrate", "payload:verify-schema", "admin:migrate-content",
      "admin:sync-site-content", "cms:sync-events-document",
    ].map((name) => [name, nothing]).concat([["start", "node server.mjs"]])),
  };
  for (const [name, scripts] of Object.entries(packages)) {
    write(path.join(origin, name, "compiler/package.json"), compiler);
    write(path.join(origin, name, "compiler/compile.js"), "#!/usr/bin/env node\nsetTimeout(() => {}, require('../../release.json').buildSeconds * 1000);\n", 0o755);
    // `next build` leaves its compiler cache behind.
    write(path.join(origin, name, "next/package.json"), { name: "next", version: "1.0.0", bin: "next.js" });
    write(path.join(origin, name, "next/next.js"), "#!/usr/bin/env node\nconst fs = require('fs');\nfs.mkdirSync('.next/cache/webpack', { recursive: true });\nfs.writeFileSync('.next/BUILD_ID', 'qa');\n", 0o755);
    write(path.join(origin, name, "package.json"), {
      name, version: "1.0.0", type: "module", scripts: { "type-check": "compile", ...scripts },
      dependencies: { next: "file:next" }, devDependencies: { compiler: "file:compiler" },
    });
    run("npm", ["install", "--package-lock-only", "--offline"], { cwd: path.join(origin, name) });
  }
  write(path.join(origin, "server/dist/index.js"), server);
  write(path.join(origin, "client/server.mjs"), client);
  write(path.join(origin, "server/migrate.mjs"), `
import { execFileSync } from "node:child_process";
execFileSync("psql", [process.env.DATABASE_URL, "-Xq1v", "ON_ERROR_STOP=1", "-f", "migration.sql"], { stdio: "inherit" });
`);
  write(path.join(origin, "server/migration.sql"), "SELECT 1;");
  write(path.join(origin, "server/scripts/preflightCatalogTranslations2365.mjs"), "");
  write(path.join(origin, "qa/run-production-static.mjs"), "");
  fs.copyFileSync(path.join(repoRoot, "deploy.sh"), path.join(origin, "deploy.sh"));
}

let version = 0;
function commit(changes = {}, files = {}) {
  version += 1;
  write(path.join(origin, "release.json"), { version, healthy: true, buildSeconds: 0, ...changes });
  for (const [name, content] of Object.entries(files)) write(path.join(origin, name), content);
  git("add", "--all");
  git("commit", "--quiet", "--message", `Release ${version}`);
  return git("rev-parse", "HEAD");
}

async function webhook(ref) {
  const response = await fetch("http://127.0.0.1:4000/api/deploy", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ ref, repo: "example/platform", branch: "deploy" }),
  });
  assert.equal(response.status, 202, await response.text());
}
const lockIsFree = () => spawnSync("flock", ["--nonblock", path.join(state, "deploy.lock"), "true"]).status === 0;
/** The result comes first, the clean-up and the end of the runner follow. */
async function finished(ref) {
  const result = await until(`result of ${ref}`, () => (status().targetRef === ref && status().finishedAt ? status() : null));
  await until("the lock is free", lockIsFree, 10);
  return result;
}

/** A release started by hand, as scripts/bootstrap-autodeploy-vps.sh does it. */
function byHand(extra = {}) {
  const child = spawn("bash", [runner], {
    env: { ...env, ...Object.fromEntries(fs.readFileSync(serverEnv, "utf8").trim().split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2)).filter(([key]) => /^(DEPLOY_|PUBLIC_URL)/.test(key))), ...extra },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const closed = new Promise((resolve) => child.once("close", (code) => resolve({ code, output })));
  return { pid: child.pid, closed };
}
const runnerPid = () => Number(run("pgrep", ["-f", `${runner} --detached`]).trim().split("\n")[0]);

const newTables = `
ALTER TABLE public.trips ADD COLUMN deploy_note text;
CREATE TABLE public.deploy_notes (id text PRIMARY KEY, trip_id text NOT NULL REFERENCES public.trips(id));
CREATE TYPE cms.deploy_state AS ENUM ('draft', 'ready');
CREATE TABLE cms.deploy_states (state cms.deploy_state);
CREATE FUNCTION public.deploy_note(value public.deploy_notes) RETURNS text LANGUAGE sql AS 'SELECT value.id';
`;

const scenarios = {
  async "a release through the webhook replaces both processes"() {
    const ref = commit();
    await webhook(ref);
    const result = await finished(ref);
    assert.equal(result.status, "success", result.message);
    assert.equal(result.activeRef, ref);
    for (const port of [3000, 4000]) assert.equal((await about(port)).version, version);
    assert.equal(fs.existsSync(path.join(result.releaseDir, "client/.next/cache/webpack")), false);
  },

  async "a restart reads the changed settings"() {
    const client = (await about(3000)).env;
    for (const name of ["JWT_SECRET", "DEPLOY_SECRET", "DEPLOY_REF"]) assert.equal(client[name], undefined, `the client knows ${name}`);
    const changed = new URL(databaseUrl);
    changed.searchParams.set("application_name", "changed");
    settings({ DATABASE_URL: changed, JWT_SECRET: "second-secret" });
    write(clientEnv, `DATABASE_URL=${changed}\n`);
    run("pm2", ["restart", "vandrouka-server", "vandrouka-client"]);
    const server = (await until("the server after a restart", about)).env;
    assert.equal(server.JWT_SECRET, "second-secret");
    assert.equal(server.DATABASE_URL, String(changed));
    assert.equal((await until("the client after a restart", () => about(3000))).env.DATABASE_URL, String(changed));
    settings();
    write(clientEnv, `DATABASE_URL=${databaseUrl}\n`);
    run("pm2", ["restart", "vandrouka-server", "vandrouka-client"]);
    await until("the server after a restart", about);
  },

  async "a failed release takes its tables back, and signals do not stop the rollback"() {
    const before = { schema: schema(), trips: sql("SELECT count(*) FROM trips"), version: (await about()).version, folders: releaseFolders() };
    const ref = commit({ healthy: false }, { "server/migration.sql": newTables });
    await webhook(ref);
    // A migration that was cut off can stay in the database and hold a lock.
    await until("the end of the migrations", () => log().includes("Starting candidate release"));
    spawn("psql", [databaseUrl, "-Xqc", "BEGIN; LOCK TABLE trips IN ACCESS SHARE MODE; SELECT pg_sleep(600)"], { env, stdio: "ignore" });
    await until("the rollback", () => log().includes("[rollback] Restoring pre-deploy database"));
    for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) process.kill(runnerPid(), signal);
    const result = await finished(ref);
    assert.equal(result.status, "rolled_back", result.message);
    assert.equal(schema(), before.schema);
    assert.equal(sql("SELECT count(*) FROM trips"), before.trips);
    assert.equal((await about()).version, before.version);
    assert.deepEqual(releaseFolders(), before.folders);
  },

  async "the same migration can be released again"() {
    const ref = commit();
    await webhook(ref);
    const result = await finished(ref);
    assert.equal(result.status, "success", result.message);
    assert.equal(sql("SELECT count(*) FROM deploy_notes"), "0");
  },

  async "a release by hand goes on after the terminal is lost"() {
    const ref = commit({}, { "server/migration.sql": "SELECT pg_sleep(1);" });
    fs.rmSync(logFile);
    const terminal = byHand();
    await until("the switch", () => log().includes("Creating pre-migration database backup"));
    process.kill(-terminal.pid, "SIGHUP");
    const result = await finished(ref);
    assert.equal(result.status, "success", result.message);
    assert.equal((await about()).version, version);
  },

  async "a release by hand shows the log and returns the exit code"() {
    commit({}, { "server/migration.sql": "SELECT 1;" });
    // The client has always received the address of the server when its own file names none.
    write(clientEnv, "");
    const { code, output } = await byHand().closed;
    write(clientEnv, `DATABASE_URL=${databaseUrl}\n`);
    assert.equal(code, 0, output);
    assert.match(output, /SUCCESS target=/);
    assert.match(output, /WARNING: DATABASE_URL .* differs/);
    assert.equal((await about(3000)).env.DATABASE_URL, databaseUrl);
    assert.equal((await byHand({ DEPLOY_REPO: "example/other" }).closed).code, 2);
    const full = await byHand({ DEPLOY_MIN_FREE_MB: "999999999" }).closed;
    assert.equal(full.code, 2);
    assert.match(status().message, /MB are free/);
  },

  async "a release over the time limit is refused before the switch"() {
    const ref = commit({ buildSeconds: 60 });
    const folders = releaseFolders();
    const { code } = await byHand({ DEPLOY_TIMEOUT_MS: "2000" }).closed;
    assert.notEqual(code, 0);
    assert.equal(status().targetRef, ref);
    assert.equal(status().status, "failed");
    assert.deepEqual(releaseFolders(), folders);
    assert.equal((await about()).version, version - 1);
  },

  async "an early refusal reports the release and frees the endpoint"() {
    const ref = commit();
    fs.renameSync(clientEnv, `${clientEnv}.away`);
    await webhook(ref);
    assert.match((await finished(ref)).message, /client env missing/);
    fs.renameSync(`${clientEnv}.away`, clientEnv);

    fs.renameSync(origin, `${origin}.away`);
    await webhook(ref);
    assert.equal((await finished(ref)).status, "failed");
    fs.renameSync(`${origin}.away`, origin);

    const lock = spawn("flock", [path.join(state, "deploy.lock"), "/bin/sleep", "30"], { detached: true });
    await until("the lock is taken", () => !lockIsFree(), 5);
    await webhook(ref);
    await until("the refusal", () => status().message === "another deployment is running", 10);
    process.kill(-lock.pid);
  },

  async "a release that fails at its very end leaves the link on the previous version"() {
    const active = fs.realpathSync(at("current"));
    const online = (await about()).version;
    const lastGood = path.join(state, "last-good-sha");
    commit();
    fs.renameSync(lastGood, `${lastGood}.away`);
    fs.mkdirSync(lastGood); // Cannot be written, and the runner writes it after it has moved the link.
    const { code, output } = await byHand().closed;
    fs.rmdirSync(lastGood);
    fs.renameSync(`${lastGood}.away`, lastGood);
    assert.notEqual(code, 0, output);
    assert.equal(status().status, "rolled_back");
    assert.equal(fs.realpathSync(at("current")), active);
    assert.equal((await about()).version, online);
  },

  async "a rollback to a server that does not answer is a failure"() {
    const active = fs.realpathSync(at("current"));
    const ref = commit({ healthy: false });
    write(path.join(active, "release.json"), { version: 0, healthy: false });
    const { code, output } = await byHand().closed;
    assert.equal(code, 99, output);
    assert.equal(status().targetRef, ref);
    assert.equal(status().status, "failed");
  },
};

async function prepare() {
  for (const port of [3000, 4000]) {
    await new Promise((resolve, reject) => {
      const probe = net.createServer().once("error", () => reject(new Error(`port ${port} is in use`))).listen(port, "127.0.0.1", () => probe.close(resolve));
    });
  }
  run("psql", [runtime.QA_DATABASE_URL, "-Xqc", `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`, "-c", `CREATE DATABASE ${database}`]);
  const dump = at("qa.dump");
  run("pg_dump", ["--format=custom", "--no-owner", `--file=${dump}`, runtime.QA_DATABASE_URL]);
  run("pg_restore", ["--no-owner", "--exit-on-error", `--dbname=${databaseUrl}`, dump]);
  sql("INSERT INTO knowledge_chunks (id, source, title, content, content_hash) VALUES ('deploy-qa', 'qa', 'title', 'content', 'hash')");

  fs.mkdirSync(origin);
  git("init", "--quiet", "--initial-branch=deploy");
  writeCandidate();
  const first = commit();
  run("git", ["clone", "--quiet", origin, at("checkout")]);
  settings();
  write(clientEnv, `DATABASE_URL=${databaseUrl}\n`);
  write(runner, fs.readFileSync(path.join(repoRoot, "deploy.sh")).toString(), 0o700);
  write(path.join(state, "last-good-sha"), first);

  // The version that is online before the first release.
  const online = path.join(releases, "online");
  fs.cpSync(at("checkout"), online, { recursive: true });
  fs.symlinkSync(serverEnv, path.join(online, "server/.env"));
  fs.symlinkSync(online, at("current"));
  const production = { ...env, NODE_ENV: "production", APP_ENV: "production" };
  run("pm2", ["start", "dist/index.js", "--name", "vandrouka-server"], { cwd: path.join(online, "server"), env: production });
  run("pm2", ["start", "npm", "--name", "vandrouka-client", "--", "start"], { cwd: path.join(online, "client"), env: { ...production, PORT: "3000" } });
  await until("the first version", async () => (await about()) && about(3000));
}

if (spawnSync("pm2", ["--version"], { env }).error) throw new Error("pm2 is not installed: npm install --global pm2");
let failed = 0;
try {
  await prepare();
  for (const [name, scenario] of Object.entries(scenarios)) {
    const started = Date.now();
    try {
      await scenario();
      console.log(`PASS ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${name}\n${error.stack}\n--- status\n${JSON.stringify(status(), null, 2)}\n--- log\n${log().slice(-6000)}`);
      break; // The next scenarios start from the state that this one leaves.
    }
  }
} finally {
  spawnSync("pm2", ["kill"], { env });
  spawnSync("psql", [runtime.QA_DATABASE_URL, "-Xqc", `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`]);
  if (process.env.QA_DEPLOY_KEEP) console.log(`kept: ${root}`);
  else fs.rmSync(root, { recursive: true, force: true });
}
console.log(failed ? "Release rehearsal failed" : "Release rehearsal passed");
if (failed) process.exitCode = 1;
