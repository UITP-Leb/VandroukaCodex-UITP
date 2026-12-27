/**
 * Every deterministic suite in one run. The build comes first and the platform starts after it:
 * a build replaces the files that a running client serves.
 * Arguments for the QA stack, such as --external-db, are passed on.
 */
import { spawnSync } from "node:child_process";

const stackArgs = process.argv.slice(2);
const windows = process.platform === "win32";

function npmRun(script, args = []) {
  console.log(`\n=== ${script} ===`);
  const command = ["run", script, ...(args.length ? ["--", ...args] : [])];
  const result = spawnSync(windows ? "cmd" : "npm", windows ? ["/c", "npm", ...command] : command, {
    stdio: "inherit", env: { ...process.env, QA_REQUIRE_AUTH: "1" },
  });
  if (result.error) console.error(result.error.message);
  return result.status === 0;
}

const failed = [];
if (!npmRun("qa:static")) failed.push("qa:static");
else {
  if (npmRun("qa:env:up", ["--production", ...stackArgs])) {
    for (const suite of ["qa:db", "qa:smoke", "qa:api", "qa:budget", "qa:e2e"]) if (!npmRun(suite)) failed.push(suite);
  } else failed.push("qa:env:up");
  if (!npmRun("qa:env:down", stackArgs)) failed.push("qa:env:down");
}

console.log(failed.length ? `\nFailed: ${failed.join(", ")}` : "\nAll suites passed");
if (failed.length) process.exitCode = 1;
