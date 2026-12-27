import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  ensureRuntimeEnv,
  loadRuntimeEnv,
  logDir,
  processFile,
  publicRuntimeSummary,
  repoRoot,
  runtimeDir,
} from "./runtime.mjs";
import { assertQaDatabaseUrl, assertQaServiceUrl } from "./safety.mjs";

const command = process.argv[2];
const destroyData = process.argv.includes("--destroy-data");
// Build both applications and serve the builds, as production does.
const production = process.argv.includes("--production");
// Use a PostgreSQL that already runs on QA_DB_PORT with the QA user and database instead of Docker.
const externalDatabase = process.argv.includes("--external-db");
const serviceScript = path.join(repoRoot, "qa", "env", "run-service.mjs");
const composeArgs = ["compose", "-p", "vandrouka-qa", "-f", path.join(repoRoot, "docker-compose.qa.yml")];

function safeRuntime() {
  const runtime = ensureRuntimeEnv();
  const databaseUrl = process.env.QA_DATABASE_URL || runtime.QA_DATABASE_URL;
  assertQaDatabaseUrl(databaseUrl);
  for (const [key, protocols] of [
    ["QA_API_URL", ["http:"]], ["QA_BASE_URL", ["http:"]],
    ["QA_FAKE_URL", ["http:"]], ["QA_WS_URL", ["ws:"]],
  ]) assertQaServiceUrl(process.env[key] || runtime[key], key, protocols);
  return { ...process.env, ...runtime, QA_DATABASE_URL: databaseUrl, DATABASE_URL: databaseUrl };
}

function sanitized(message, runtime) {
  let output = String(message || "");
  for (const [key, value] of Object.entries(runtime || {})) {
    if (/SECRET|PASSWORD|TOKEN|DATABASE_URL/i.test(key) && String(value).length > 5) {
      output = output.split(String(value)).join("[redacted]");
    }
  }
  return output.replace(/postgres(?:ql)?:\/\/[^\s@]+@/gi, "postgresql://[redacted]@");
}

function run(executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd: options.cwd || repoRoot,
    env: options.env,
    encoding: "utf8",
    windowsHide: true,
    stdio: options.capture === false ? "inherit" : "pipe",
  });
  if (result.error || result.status !== 0) {
    const detail = sanitized(result.error?.message || result.stderr || result.stdout, options.env);
    throw new Error(`${options.label || executable} failed${detail ? `: ${detail.trim()}` : ""}`);
  }
  return (result.stdout || "").trim();
}

function docker(args, env, options = {}) {
  return run("docker", [...composeArgs, ...args], { env, label: `docker compose ${args.join(" ")}`, ...options });
}

function npmRun(cwd, script, env) {
  if (process.platform === "win32") {
    run("cmd.exe", ["/d", "/s", "/c", `npm run ${script}`], { cwd, env, label: `npm run ${script}`, capture: false });
  } else run("npm", ["run", script], { cwd, env, label: `npm run ${script}`, capture: false });
}

function prerequisite(executable, args, label) {
  const result = spawnSync(executable, args, { encoding: "utf8", windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`${label} is required for the local QA environment`);
  return String(result.stdout || result.stderr).trim().split(/\r?\n/)[0];
}

function checkPrerequisites() {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < 20) throw new Error(`Node.js 20+ is required, found ${process.versions.node}`);
  return {
    node: process.versions.node,
    npm: process.platform === "win32"
      ? prerequisite("cmd.exe", ["/d", "/s", "/c", "npm --version"], "npm")
      : prerequisite("npm", ["--version"], "npm"),
    ...(externalDatabase ? {} : {
      docker: prerequisite("docker", ["--version"], "Docker"),
      compose: prerequisite("docker", ["compose", "version"], "Docker Compose"),
    }),
  };
}

async function waitFor(label, probe, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await probe()) return;
    } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${label} did not become ready${lastError ? `: ${lastError.message}` : ""}`);
}

async function waitForUrl(label, url, timeoutMs = 180_000) {
  await waitFor(label, async () => {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(4_000) });
    return response.status < 500;
  }, timeoutMs);
}

function readProcesses() {
  if (!fs.existsSync(processFile)) return {};
  try { return JSON.parse(fs.readFileSync(processFile, "utf8")); } catch { return {}; }
}

function writeProcesses(processes) {
  fs.mkdirSync(path.dirname(processFile), { recursive: true });
  fs.writeFileSync(processFile, `${JSON.stringify(processes, null, 2)}\n`, "utf8");
}

function isAlive(pid) {
  if (!Number.isInteger(pid)) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** The command line of a process. It is empty when the process has finished. */
function commandLineOf(pid) {
  if (process.platform === "linux") {
    try { return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " "); } catch { return ""; }
  }
  const probe = process.platform === "win32"
    ? spawnSync("powershell.exe", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter \"ProcessId = ${pid}\").CommandLine`], { encoding: "utf8", windowsHide: true })
    : spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  if (probe.error) throw new Error(`Cannot tell which program has PID ${pid}: ${probe.error.message}`);
  return String(probe.stdout);
}

/** A saved number proves nothing by itself: after a restart of the computer it may belong to another program. */
function isRunning(name, record) {
  return isAlive(record?.pid) && commandLineOf(record.pid).replaceAll('"', "").includes(`${serviceScript} ${name}`);
}

function startService(name, env) {
  const processes = readProcesses();
  if (isRunning(name, processes[name])) return processes[name];
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, `${name}.log`);
  const output = fs.openSync(logPath, "a");
  const child = spawn(process.execPath, [serviceScript, name], {
    cwd: repoRoot,
    env,
    detached: true,
    stdio: ["ignore", output, output],
    windowsHide: true,
  });
  child.unref();
  fs.closeSync(output);
  processes[name] = { pid: child.pid, startedAt: new Date().toISOString(), logPath, ...(production ? { production } : {}) };
  writeProcesses(processes);
  return processes[name];
}

/** Signals the service together with the programs it started. False when none of them is left. */
function signalGroup(pid, signal) {
  try { process.kill(-pid, signal); return true; } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

async function stopServices() {
  for (const [name, record] of Object.entries(readProcesses())) {
    if (!isRunning(name, record)) continue;
    if (process.platform === "win32") {
      run("taskkill.exe", ["/PID", String(record.pid), "/T", "/F"], { label: `stop ${name}` });
    } else if (signalGroup(record.pid, "SIGTERM")) {
      // A service that does not end by itself must not keep the rest of the stack running.
      await waitFor(`Stop of ${name}`, () => !signalGroup(record.pid, 0), 20_000).catch(() => signalGroup(record.pid, "SIGKILL"));
    }
  }
}

async function startDatabase(env) {
  docker(["up", "-d", "postgres-qa"], env, { capture: false });
  await waitFor("PostgreSQL", async () => {
    const primary = spawnSync("docker", [...composeArgs, "exec", "-T", "postgres-qa", "sh", "-c", "test \"$(head -n 1 /var/lib/postgresql/data/postmaster.pid)\" = \"1\""], { env, encoding: "utf8", windowsHide: true });
    if (primary.status !== 0) return false;
    const sql = spawnSync("docker", [...composeArgs, "exec", "-T", "postgres-qa", "psql", "-U", env.QA_DB_USER, "-d", env.QA_DB_NAME, "-Atqc", "SELECT 1"], { env, encoding: "utf8", windowsHide: true });
    return sql.status === 0 && sql.stdout.trim() === "1";
  });
  docker(["exec", "-T", "postgres-qa", "psql", "-U", env.QA_DB_USER, "-d", env.QA_DB_NAME, "-c", "CREATE EXTENSION IF NOT EXISTS \"uuid-ossp\";"], env);
}

async function up() {
  const env = safeRuntime();
  const versions = checkPrerequisites();
  // A running server keeps the build it has started with, and a new build replaces its files.
  if (production || Object.values(readProcesses()).some((record) => record.production)) await stopServices();
  if (!externalDatabase) await startDatabase(env);
  npmRun(path.join(repoRoot, "server"), "migrate", env);
  npmRun(path.join(repoRoot, "client"), "payload:migrate", env);

  if (production) {
    npmRun(path.join(repoRoot, "server"), "build", env);
    npmRun(path.join(repoRoot, "client"), "build:prod", { ...env, NODE_ENV: "production" });
    env.QA_SERVE_BUILD = "1";
  }

  startService("fake", env);
  await waitForUrl("QA fake services", `${env.QA_FAKE_URL}/health`, 30_000);
  startService("api", env);
  startService("client", env);
  await Promise.all([
    waitForUrl("Express API", `${env.QA_API_URL}/api/health`),
    waitForUrl("Next application", `${env.QA_BASE_URL}/ru/auth`),
  ]);
  // Express seeds and deactivates the canonical catalog during startup. Apply
  // semantic QA aliases only after readiness so deterministic POIs stay active.
  run(process.execPath, [path.join(repoRoot, "qa", "fixtures.mjs")], { env, label: "QA fixtures", capture: false });
  for (const route of ["/", "/ru/auth", "/ru/register", "/ru/planner", "/ru/dashboard/trips", "/ru/dashboard/news", "/ru/dashboard/friends", "/ru/dashboard/profile", "/ru/tariffs"]) {
    await waitForUrl(`Next warmup ${route}`, `${env.QA_BASE_URL}${route}`);
  }
  console.log(JSON.stringify({ ok: true, versions, ...publicRuntimeSummary(env) }, null, 2));
}

async function status() {
  const env = safeRuntime();
  checkPrerequisites();
  const processes = readProcesses();
  const postgres = externalDatabase
    || docker(["ps", "--status", "running", "--services"], env).split(/\r?\n/).includes("postgres-qa");
  const urls = {
    fake: `${env.QA_FAKE_URL}/health`, api: `${env.QA_API_URL}/api/health`,
    client: `${env.QA_BASE_URL}/ru/auth`,
  };
  const services = {};
  for (const [name, url] of Object.entries(urls)) {
    let ready = false;
    try { const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(3_000) }); ready = response.status < 500; } catch { /* not ready */ }
    services[name] = { processAlive: isRunning(name, processes[name]), ready };
  }
  const ok = postgres && Object.values(services).every((service) => service.processAlive && service.ready);
  console.log(JSON.stringify({ ok, postgres, services, ...publicRuntimeSummary(env) }, null, 2));
  if (!ok) process.exitCode = 1;
}

async function down() {
  if (!Object.keys(loadRuntimeEnv(false)).length) {
    console.log("[qa-env] already down; no runtime state exists");
    return;
  }
  const env = safeRuntime();
  await stopServices();
  if (!externalDatabase) {
    docker(destroyData ? ["down", "--volumes", "--remove-orphans"] : ["down", "--remove-orphans"], env, { capture: false });
  }
  writeProcesses({});
  if (destroyData) {
    const resolved = path.resolve(runtimeDir);
    const expected = path.resolve(repoRoot, "qa", ".runtime");
    if (resolved !== expected) throw new Error(`Refusing unexpected runtime deletion: ${resolved}`);
    fs.rmSync(resolved, { recursive: true, force: true });
  }
  console.log(`[qa-env] stopped; QA database ${externalDatabase ? "left running" : destroyData ? "volume removed" : "volume preserved"}`);
}

if (command === "up") await up();
else if (command === "status") await status();
else if (command === "down") await down();
else throw new Error("Usage: node qa/env/cli.mjs <up|status|down> [--production] [--external-db] [--destroy-data]");
