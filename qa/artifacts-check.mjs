import fs from "node:fs/promises";
import path from "node:path";
import { repoRoot } from "./env/runtime.mjs";
import { assertArtifactPath } from "./env/safety.mjs";
import { readZip } from "./env/zip.mjs";

const artifactsRoot = path.join(repoRoot, "qa", "artifacts");
assertArtifactPath(artifactsRoot, artifactsRoot);
const failures = [];
let checked = 0;

const secretPatterns = [
  ["private key", /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/],
  ["OpenRouter key", /\bsk-or-v1-[A-Za-z0-9_-]{16,}\b/],
  ["bearer token", /\bBearer\s+(?!\[redacted\])[A-Za-z0-9._~-]{16,}/i],
  ["JWT", /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/],
  ["database credential", /postgres(?:ql)?:\/\/[^\s:@/]+:[^\s@/]+@/i],
  ["sensitive JSON field", /"(?:password|refreshToken|accessToken|cookie|authorization|totp_secret)"\s*:\s*"(?!\[redacted\]|<redacted>|null)[^"]+"/i],
  ["non-fixture email", /[A-Z0-9._%+-]+@(?![A-Z0-9.-]+\.(?:test|invalid)\b)[A-Z0-9.-]+\.[A-Z]{2,}/i],
];

function scanText(label, text) {
  for (const [finding, pattern] of secretPatterns) if (pattern.test(text)) failures.push(`${label}: ${finding}`);
}

async function scanZip(candidate) {
  const label = path.relative(repoRoot, candidate);
  let entries;
  try { entries = readZip(await fs.readFile(candidate)); } catch (error) {
    failures.push(`${label}: archive could not be inspected (${error.message})`);
    return;
  }
  for (const entry of entries) {
    if (path.isAbsolute(entry.name) || entry.name.split(/[\\/]/).includes("..")) {
      failures.push(`${label}: unsafe archive entry`);
      continue;
    }
    if (/\.(?:png|jpe?g|webp|webm|woff2?|ttf)$/i.test(entry.name)) continue;
    try { scanText(`${label}!${entry.name}`, entry.read().toString("utf8")); } catch (error) {
      failures.push(`${label}!${entry.name}: entry could not be inspected (${error.message})`);
    }
  }
}

async function walk(directory) {
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const candidate = assertArtifactPath(artifactsRoot, path.join(directory, entry.name));
    if (entry.isDirectory()) await walk(candidate);
    else {
      checked += 1;
      if (/\.zip$/i.test(entry.name)) {
        await scanZip(candidate);
        continue;
      }
      if (/\.har$/i.test(entry.name)) {
        const text = await fs.readFile(candidate, "utf8");
        scanText(path.relative(repoRoot, candidate), text);
        continue;
      }
      const buffer = await fs.readFile(candidate);
      if (buffer.includes(0)) {
        if (!/\.(?:png|jpe?g|webp|webm)$/i.test(entry.name) && process.env.QA_ARTIFACT_ALLOW_BINARY !== "1") failures.push(`${path.relative(repoRoot, candidate)}: binary artifact is not allowlisted`);
        continue;
      }
      const text = buffer.toString("utf8");
      scanText(path.relative(repoRoot, candidate), text);
    }
  }
}

await walk(artifactsRoot);
if (failures.length) {
  console.error(`[qa-artifacts] rejected ${failures.length} unsafe artifact finding(s):`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else console.log(`[qa-artifacts] ${checked} file(s) passed secret and privacy checks`);
