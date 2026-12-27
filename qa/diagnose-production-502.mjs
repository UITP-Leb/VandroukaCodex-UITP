import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const site = (process.argv[2] || "https://beltripplanner.com").replace(/\/$/, "");
const paths = ["/", "/ru/auth", "/api/health", "/api/auth/session", "/sw.js"];

async function probe(url) {
  const started = Date.now();
  try {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
    const body = await response.text();
    return {
      url,
      method: "GET",
      status: response.status,
      durationMs: Date.now() - started,
      headers: Object.fromEntries([...response.headers.entries()].filter(([key]) => !/cookie|authorization|token/i.test(key))),
      bodyPreview: body.slice(0, 500),
      // The names of build files change with every release, so the page itself tells which one to ask for.
      buildFile: body.match(/\/_next\/static\/chunks\/[^"'\\\s]+\.js/)?.[0],
    };
  } catch (error) {
    return {
      url,
      method: "GET",
      status: "NETWORK_ERROR",
      durationMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const results = [];
for (const path of paths) results.push(await probe(`${site}${path}`));
const buildFile = results.find((item) => item.buildFile)?.buildFile;
if (buildFile) results.push(await probe(`${site}${buildFile}`));

const works = (item) => item.status >= 200 && item.status < 400;
const gatewayError = (item) => [502, 503, 504].includes(item.status);
const at = (path) => results.find((item) => item.url === `${site}${path}`);
const nextBroken = results.some((item) => /\/ru\/auth|\/api\/auth\/session|_next\/static/.test(item.url) && gatewayError(item));

// Code 0: the site works. 1: a part of it fails. 2: nothing answers.
const [conclusion, exitCode] = results.every((item) => item.status === "NETWORK_ERROR")
  ? ["the server does not answer at all: check the machine, DNS, the firewall and nginx", 2]
  : results.every(gatewayError)
  ? ["nginx is reachable, but frontend/API/static upstream is unavailable or misrouted", 2]
  : results.every(works) && buildFile
  ? ["everything works: pages, API, session and build files answer", 0]
  : works(at("/")) && works(at("/api/health")) && nextBroken
  ? ["server landing and Express are reachable; Next frontend/Auth upstream is unavailable or misrouted", 1]
  : results.every(works)
  ? ["every address answers, but the pages name no build file: another application may answer instead of Next", 1]
  : ["mixed failure; inspect per-URL status", 1];

const artifactsDir = resolve("qa", "artifacts", `production-502-${new Date().toISOString().replace(/[:.]/g, "-")}`);
mkdirSync(artifactsDir, { recursive: true });
writeFileSync(resolve(artifactsDir, "production-502.json"), JSON.stringify({ conclusion, results }, null, 2), "utf8");

console.log(conclusion);
for (const result of results) console.log(`${result.status} ${result.method} ${result.url}`);
console.log(`Artifacts: ${artifactsDir}`);
process.exit(exitCode);
