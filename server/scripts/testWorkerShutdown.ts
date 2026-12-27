/**
 * A stopped background worker ends at once and gives its lock to the next one, whether it works or waits.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";

const running: ChildProcess[] = [];

async function startWorker(message: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["--import", "tsx", "src/worker.ts"], {
    env: {
      ...process.env, APP_ENV: "qa", QA_DISABLE_EXTERNAL_STARTUP_TASKS: "true", TRIP_REMINDERS_ENABLED: "false",
      JWT_SECRET: "worker-test-secret-0123456789abcdef", SERVICE_TOKEN: "worker-test-token-0123456789abcdef",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  running.push(child);
  let output = "";
  await new Promise<void>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.includes(message)) resolve();
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", (code) => reject(new Error(`the worker ended with ${code}: ${output}`)));
    setTimeout(() => reject(new Error(`no "${message}": ${output}`)), 60_000).unref();
  });
  return child;
}

async function stop(name: string, child: ChildProcess): Promise<void> {
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
  const startedAt = Date.now();
  child.kill("SIGTERM");
  const code = await ended;
  if (process.platform !== "win32") assert.equal(code, 0, name);
  // The guard of the process ends it by force after ten seconds.
  assert.ok(Date.now() - startedAt < 5_000, `${name} took ${Date.now() - startedAt} ms`);
}

try {
  const active = await startWorker("[worker] ready");
  await stop("a waiting worker", await startWorker("waiting to take over"));
  await stop("the active worker", active);
  await stop("the next worker", await startWorker("[worker] ready"));
} finally {
  for (const child of running) child.kill("SIGKILL");
}

console.log("Worker shutdown tests passed");
