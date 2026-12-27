/**
 * The full check of a release in one run. The build comes first and the platform starts after it:
 * a build replaces the files that a running client serves.
 * Arguments for the QA stack, such as --external-db, are passed on.
 */
import { spawnSync } from "node:child_process";

const stackArgs = process.argv.slice(2);
const windows = process.platform === "win32";
// These two ask real providers and end with code 2 when they have no keys.
const needKeys = ["qa:alesya", "qa:providers"];
const failed = [];
const skipped = [];

function npmRun(script, args = [], env = process.env) {
  console.log(`\n=== ${script} ===`);
  const command = ["run", script, ...(args.length ? ["--", ...args] : [])];
  const result = spawnSync(windows ? "cmd" : "npm", windows ? ["/c", "npm", ...command] : command, {
    stdio: "inherit", env: { ...env, QA_REQUIRE_AUTH: "1" },
  });
  if (result.error) console.error(result.error.message);
  if (result.status === 2 && needKeys.includes(script)) skipped.push(script);
  else if (result.status !== 0) failed.push(script);
  return result.status === 0;
}

function onStack(suites, env) {
  if (npmRun("qa:env:up", ["--production", ...stackArgs], env)) for (const suite of suites) npmRun(suite, [], env);
  npmRun("qa:env:down", stackArgs, env);
}

if (npmRun("qa:static")) {
  // The other suites expect the recorded services, so real keys get a stack of their own.
  const recorded = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("QA_REAL_")));
  const hasKeys = Object.keys(recorded).length < Object.keys(process.env).length;
  onStack(["qa:db", "qa:smoke", "qa:api", "qa:budget", "qa:e2e", ...(hasKeys ? [] : needKeys)], recorded);
  if (hasKeys) onStack(needKeys, process.env);
}

if (skipped.length) console.log(`\nSKIPPED, not checked by this run: ${skipped.join(", ")}. The keys they need are listed in docs/local-qa-environment.md.`);
console.log(failed.length ? `\nFailed: ${failed.join(", ")}` : "\nNo suite failed");
if (failed.length) process.exitCode = 1;
