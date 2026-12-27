import { spawnSync } from "node:child_process";

const commands = [
  ["static", "npm", ["run", "qa:static"]],
  ["api", "npm", ["run", "qa:api"]],
  ["alesya", "npm", ["run", "qa:alesya"]],
  ["providers", "npm", ["run", "qa:providers"]],
  ["e2e", "npm", ["run", "qa:e2e"]],
];
// These two ask real providers and end with code 2 when they have no keys.
const needKeys = new Set(["alesya", "providers"]);
const skipped = [];
let failed = false;
for (const [name, command, args] of commands) {
  console.log(`\n=== ${name} ===`);
  const result = spawnSync(command, args, { stdio: "inherit", env: { ...process.env, QA_REQUIRE_AUTH: "1" } });
  if (result.status === 2 && needKeys.has(name)) skipped.push(name);
  else if (result.status !== 0) failed = true;
}
if (skipped.length) console.log(`\nSKIPPED, not checked by this run: ${skipped.join(", ")}. The keys they need are listed in docs/local-qa-environment.md.`);
if (failed) process.exitCode = 1;
