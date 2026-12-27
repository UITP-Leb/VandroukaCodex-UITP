import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { assertAnswers, assertTestServer, socketUrl, targetUrl } from "../load/target.js";
import { assertArtifactPath, assertQaDatabaseUrl, assertQaPort, assertQaServiceUrl, redactDatabaseUrl } from "./safety.mjs";
import { createRuntimeEnv, foreignKeys, realProviderEnv } from "./runtime.mjs";
import { readZip } from "./zip.mjs";

const safeDb = "postgresql://vandrouka_qa:local-only@127.0.0.1:55432/vandrouka_qa";
const parsed = assertQaDatabaseUrl(safeDb);
assert.equal(parsed.database, "vandrouka_qa");
assert.equal(parsed.user, "vandrouka_qa");
assert.match(redactDatabaseUrl(safeDb), /:\*\*\*@/);
assert.equal(assertQaPort("56432"), "56432");
assert.throws(() => assertQaPort("not-a-port"), /integer TCP port/);
assert.throws(() => assertQaPort("80"), /between 1024 and 65535/);

for (const unsafe of [
  "postgresql://vandrouka_qa:x@203.0.113.10:5432/vandrouka_qa",
  "postgresql://vandrouka_qa:x@db.example.com:5432/vandrouka_qa",
  "postgresql://vandrouka:x@127.0.0.1:55432/vandrouka_qa",
  "postgresql://vandrouka_qa:x@127.0.0.1:55432/vandrouka",
  "postgresql://vandrouka_qa:x@127.0.0.1:55432/beltripplanner_production",
]) {
  assert.throws(() => assertQaDatabaseUrl(unsafe), /QA|production|local|qa segment/i, unsafe);
}

assert.equal(assertQaServiceUrl("http://127.0.0.1:4100", "QA_API_URL"), "http://127.0.0.1:4100");
assert.throws(() => assertQaServiceUrl("https://beltripplanner.com", "QA_BASE_URL"), /QA_BASE_URL/);
assert.throws(() => assertQaServiceUrl("https://example.com", "QA_BASE_URL"), /QA_BASE_URL/);

const artifactsRoot = path.resolve("qa", "artifacts");
assert.equal(assertArtifactPath(artifactsRoot, path.join(artifactsRoot, "suite-run")), path.join(artifactsRoot, "suite-run"));
assert.throws(() => assertArtifactPath(artifactsRoot, path.resolve("server")), /escapes/);

// The services never get the account of a real provider, wherever a developer keeps it.
const runtime = createRuntimeEnv();
for (const name of ["YANDEX_RASP_API_KEY", "TAVILY_API_KEY", "GEOAPIFY_API_KEY", "PEXELS_API_KEY", "UNSPLASH_ACCESS_KEY", "WEBPAY_SECRET", "RESEND_API_KEY"]) {
  assert.equal(runtime[name], "", `${name} is blank`);
}
const checkout = fs.mkdtempSync(path.join(os.tmpdir(), "qa-env-"));
try {
  for (const project of ["client", "server"]) fs.mkdirSync(path.join(checkout, project));
  fs.writeFileSync(path.join(checkout, "client/.env.local"), "NEXT_PUBLIC_APP_URL=http://localhost:3000\nFUTURE_API_KEY=x\n# OLD_API_KEY=x\nSERVICE_TOKEN=x\n");
  fs.writeFileSync(path.join(checkout, "server/.env"), "export OTHER_SECRET='x'\nQA_OWN_TOKEN=x\n");
  fs.writeFileSync(path.join(checkout, "server/.env.example"), "SAMPLE_API_KEY=\n");
  const found = foreignKeys(runtime, checkout).filter((name) => !(name in process.env));
  assert.deepEqual(found.sort(), ["FUTURE_API_KEY", "OTHER_SECRET"]);
} finally {
  fs.rmSync(checkout, { recursive: true, force: true });
}

// Playwright traces are ZIP archives with stored and deflated entries.
function zip(files) {
  const parts = [];
  const list = [];
  let offset = 0;
  for (const [name, text, method] of files) {
    const content = Buffer.from(text);
    const packed = method === 8 ? zlib.deflateRawSync(content) : content;
    const sizes = Buffer.alloc(16);
    sizes.writeUInt32LE(zlib.crc32(content), 0);
    sizes.writeUInt32LE(packed.length, 4);
    sizes.writeUInt32LE(content.length, 8);
    sizes.writeUInt16LE(Buffer.byteLength(name), 12);
    const local = Buffer.alloc(14);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    const central = Buffer.alloc(16);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(offset, 10);
    const record = Buffer.concat([local, sizes, Buffer.from(name), packed]);
    list.push(Buffer.concat([central, sizes, place, Buffer.from(name)]));
    parts.push(record);
    offset += record.length;
  }
  const directory = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}
const archive = zip([["trace.network", "a long line ".repeat(200), 8], ["ресурс.txt", "stored", 0], ["odd.bin", "text", 99]]);
const [deflated, stored, unknown] = readZip(archive);
assert.equal(deflated.name, "trace.network");
assert.equal(deflated.read().toString(), "a long line ".repeat(200));
assert.equal(stored.name, "ресурс.txt");
assert.equal(stored.read().toString(), "stored");
assert.throws(() => unknown.read(), /unsupported compression/);
const damaged = Buffer.from(archive);
damaged[damaged.indexOf("stored")] ^= 1;
assert.throws(() => readZip(damaged)[1].read(), /checksum/);
assert.throws(() => readZip(Buffer.from("this is no archive at all")), /not a ZIP/);
assert.throws(() => readZip(archive.subarray(0, 200)), /not a ZIP/);

// The stack asks a real provider only when a QA_REAL_ variable says so; an ordinary key in the shell changes nothing.
assert.deepEqual(realProviderEnv({ OPENROUTER_API_KEY: "shell", YANDEX_RASP_API_KEY: "shell", QA_REAL_OPENROUTER_API_KEY: " " }), {});
assert.match(runtime.OPENROUTER_BASE_URL, /^http:\/\/127\.0\.0\.1:/);
assert.equal(runtime.YANDEX_RASP_API_KEY, "");
const real = { ...runtime, ...realProviderEnv({ QA_REAL_OPENROUTER_API_KEY: "own", QA_REAL_SMTP_HOST: "mail.example.test" }) };
assert.equal(real.OPENROUTER_API_KEY, "own");
assert.equal(real.OPENROUTER_BASE_URL, "");
assert.deepEqual([real.SMTP_HOST, real.SMTP_PORT, real.SMTP_AUTH_REQUIRED], ["mail.example.test", "587", "true"]);
assert.equal(real.YANDEX_RASP_API_KEY, "", "one real provider does not switch on another");

// The load scripts take no default address and refuse the live site and a server in production mode.
assert.equal(targetUrl("BACKEND_URL", "http://127.0.0.1:4100/"), "http://127.0.0.1:4100");
assert.equal(socketUrl("", "https://staging.example.test"), "wss://staging.example.test/ws");
assert.throws(() => targetUrl("APP_URL", undefined), /APP_URL must name a test server/);
assert.throws(() => targetUrl("BACKEND_URL", "http://127.0.0.1:4100/api"), /must name a test server/);
assert.throws(() => targetUrl("APP_URL", "https://beltripplanner.com"), /production site/);
assert.throws(() => socketUrl("wss://beltripplanner.com/ws", "http://127.0.0.1:4100"), /production site/);
const health = (environment) => ({ status: 200, body: JSON.stringify({ ok: true, environment }) });
const healthUrl = "http://127.0.0.1:4100/api/health";
for (const environment of ["qa", "development"]) assertTestServer(healthUrl, health(environment));
for (const environment of ["production", undefined]) assert.throws(() => assertTestServer(healthUrl, health(environment)), /reports the environment/);
assert.throws(() => assertTestServer(healthUrl, { status: 200, body: "<html>" }), /"unknown"/);
assertTestServer(healthUrl, health("production"), "YES");
assert.throws(() => assertTestServer(healthUrl, { status: 0, body: "" }, "YES"), /did not answer/);
assert.throws(() => assertAnswers(healthUrl, { status: 404, body: "" }), /HTTP 404/);

console.log("[qa-env-safety] all checks passed");
