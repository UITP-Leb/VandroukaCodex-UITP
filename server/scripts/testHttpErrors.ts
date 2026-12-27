/**
 * Behaviour of the HTTP layer when a request or a handler fails.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import express from "express";
import sharp from "sharp";
import { ZodError } from "zod";
import type { DbClient } from "../src/db.js";

process.env.JWT_SECRET ??= "http-errors-test-secret-0123456789abcdef";
process.env.SERVICE_TOKEN ??= "http-errors-test-token-0123456789abcdef";

const { createApp } = await import("../src/app.js");
const { attachWebSocketServer } = await import("../src/ws/upgrade.js");
const { errorHandler, jsonBody } = await import("../src/lib/httpErrors.js");
const { signAccess } = await import("../src/auth/jwt.js");
const { pool, runMigrations, withTransaction } = await import("../src/db.js");

const strayRejections: unknown[] = [];
process.on("unhandledRejection", (reason) => strayRejections.push(reason));

let passed = 0;
async function check(name: string, run: () => Promise<void>) {
  await run();
  passed += 1;
  console.log(`PASS ${name}`);
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const server = http.createServer(createApp(["http://localhost:3000"]));
attachWebSocketServer(server);
const base = await listen(server);
const port = (server.address() as AddressInfo).port;
const auth = { authorization: `Bearer ${signAccess({ sub: "00000000-0000-4000-8000-000000000001", email: "qa@example.test", name: "QA" })}` };

const alive = async () => assert.equal((await fetch(`${base}/api/health`)).status, 200);

await check("NUL byte or broken encoding in the address is a 400", async () => {
  for (const url of ["/api/news/%00", "/api/news/%E0%A4%A", "/api/news/x?q=%00", "/api/trips/invites/%00", "/api/locations/catalog/%00"]) {
    const response = await fetch(base + url);
    assert.equal(response.status, 400, url);
    assert.equal((await response.json() as { code: string }).code, "INVALID_URL", url);
  }
  await alive();
});

await check("malformed identifiers get a 4xx answer instead of hanging", async () => {
  const paths = ["/api/trips/not-a-uuid", "/api/trips/not-a-uuid/chat", "/api/trips/not-a-uuid/route", "/api/friends/not-a-uuid", "/api/notifications/not-a-uuid", "/api/news/unknown"];
  for (const url of paths) {
    const response = await fetch(base + url, { headers: auth, signal: AbortSignal.timeout(5_000) });
    assert.ok(response.status >= 400 && response.status < 500, `${url} -> ${response.status}`);
  }
  await alive();
});

await check("malformed, oversized and missing JSON bodies are client errors", async () => {
  const post = (url: string, body?: string) =>
    fetch(base + url, { method: "POST", headers: { "content-type": "application/json" }, body });
  assert.equal((await post("/api/auth/login", "{bad")).status, 400);
  assert.equal((await post("/api/auth/login")).status, 400);
  assert.equal((await post("/api/auth/login", JSON.stringify({ pad: "x".repeat(5_300_000) }))).status, 413);
  const guest = await post("/api/guest-planner/preview", JSON.stringify({ pad: "x".repeat(40_000) }));
  assert.equal(guest.status, 413);
  assert.deepEqual(await guest.json(), { error: "GUEST_PLANNER_PAYLOAD_TOO_LARGE" });
  await alive();
});

await check("rejected handlers reach the single error handler", async () => {
  const app = express();
  app.use(jsonBody("1kb"));
  app.get("/boom", async () => { throw new Error("secret detail"); });
  app.get("/zod", async () => { throw new ZodError([]); });
  app.get("/pg", async () => { await pool.query("SELECT 'x'::uuid"); });
  app.get("/gone", async () => { await pool.query("INSERT INTO trip_members (trip_id, user_id, role) VALUES ('none', 'none', 'member')"); });
  app.get("/twice", async () => { await pool.query("INSERT INTO schema_migrations (id) SELECT id FROM schema_migrations LIMIT 1"); });
  app.get("/status", async () => { throw Object.assign(new Error("teapot"), { status: 418 }); });
  app.use(errorHandler);
  const probe = http.createServer(app);
  const url = await listen(probe);
  const previous = process.env.APP_ENV;
  process.env.APP_ENV = "production";
  const boom = await fetch(`${url}/boom`);
  process.env.APP_ENV = previous;
  if (previous === undefined) delete process.env.APP_ENV;
  assert.equal(boom.status, 500);
  assert.deepEqual(await boom.json(), { error: "Internal server error" });
  assert.equal((await fetch(`${url}/zod`)).status, 400);
  assert.equal((await fetch(`${url}/pg`)).status, 400);
  for (const path of ["/gone", "/twice"]) {
    const conflict = await fetch(url + path);
    assert.equal(conflict.status, 409, path);
    assert.deepEqual(await conflict.json(), { error: "The data has changed in the meantime", code: "DATA_CONFLICT" }, path);
  }
  assert.equal((await fetch(`${url}/status`)).status, 418);
  probe.close();
});

await check("a damaged photo of a partner is named as the reason", async () => {
  const picture = await sharp({ create: { width: 300, height: 300, channels: 3, background: "green" } }).jpeg().toBuffer();
  for (const photo of [picture.subarray(0, picture.length / 2), Buffer.from("not a picture")]) {
    const form = new FormData();
    const fields = {
      requestType: "catalog", objectName: "Object", category: "food", address: "Minsk", contactName: "Partner",
      phone: "+375290000000", email: "partner@example.test", description: "A place to eat in the centre",
    };
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    form.set("photo", new Blob([new Uint8Array(photo)], { type: "image/jpeg" }), "photo.jpg");
    for (const [language, reason] of [["ru", /повреждена/], ["be", /пашкоджана/], ["en", /damaged/], ["zh", /损坏/]] as const) {
      const response = await fetch(`${base}/api/partner-requests`, { method: "POST", headers: { "accept-language": language }, body: form });
      assert.equal(response.status, 400);
      assert.match(((await response.json()) as { error: string }).error, reason);
    }
  }
  await alive();
});

await check("WebSocket handshake survives bad addresses and dropped sockets", async () => {
  const handshake = (path: string, host: string, drop = false) =>
    new Promise<string>((resolve) => {
      let answer = "";
      const socket = net.connect(port, "127.0.0.1", () => {
        socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n`);
        if (drop) socket.resetAndDestroy();
      });
      socket.on("data", (chunk) => (answer += chunk));
      socket.on("error", () => undefined);
      socket.on("close", () => resolve(answer.split("\r\n")[0] ?? ""));
    });
  const token = auth.authorization.slice(7);
  assert.match(await handshake("//", "bad host]"), /^(HTTP\/1\.1 400.*)?$/);
  assert.match(await handshake("/ws", "x"), /400/);
  assert.match(await handshake("/ws?token=bad&tripId=1", "x"), /401/);
  assert.match(await handshake(`/ws?token=${token}&tripId=none`, "x"), /403/);
  assert.match(await handshake(`/ws?token=${token}&tripId=%00`, "x"), /400/);
  await Promise.all(Array.from({ length: 20 }, () => handshake(`/ws?token=${token}&tripId=none`, "x", true)));
  await alive();
});

await check("a connection lost during a transaction fails that transaction only", async () => {
  const pidOf = async (client: DbClient) => (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
  const terminate = (pid: number) => pool.query("SELECT pg_terminate_backend($1)", [pid]);
  const inUse = () => pool.totalCount - pool.idleCount;
  // The dropped sockets above and `terminate` itself may still have a query running.
  const settled = async () => {
    for (let attempt = 0; attempt < 100 && inUse() > 0; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    return inUse();
  };
  await settled();
  // Between two statements, with an error of its own.
  await assert.rejects(
    withTransaction(async (client) => {
      await terminate(await pidOf(client));
      await new Promise((resolve) => setTimeout(resolve, 100));
      throw new Error("original failure");
    }),
    /original failure/
  );
  // Between two statements and in the middle of one.
  await assert.rejects(withTransaction(async (client) => {
    await terminate(await pidOf(client));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await client.query("SELECT 1");
  }));
  await assert.rejects(withTransaction(async (client) => {
    const pid = await pidOf(client);
    setTimeout(() => void terminate(pid), 50);
    await client.query("SELECT pg_sleep(5)");
  }), /terminat/);
  assert.equal(await settled(), 0, "the lost connections left the pool");
  assert.equal(await withTransaction(async (client) => (await client.query<{ one: number }>("SELECT 1 AS one")).rows[0]!.one), 1);
  await alive();
});

await check("migrations report a lost connection instead of ending the process", async () => {
  const blocker = await pool.connect();
  try {
    await blocker.query("SELECT pg_advisory_lock(hashtext('vandrouka_schema_migrations'))");
    const migrating = assert.rejects(runMigrations(), /terminat/);
    let waiting: { pid: number }[] = [];
    for (let attempt = 0; attempt < 100 && waiting.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      waiting = (await pool.query<{ pid: number }>(
        "SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'SELECT pg_advisory_lock(hashtext(%' AND datname = current_database()"
      )).rows;
    }
    assert.equal(waiting.length, 1);
    await pool.query("SELECT pg_terminate_backend($1)", [waiting[0]!.pid]);
    await migrating;
  } finally {
    await blocker.query("SELECT pg_advisory_unlock_all()");
    blocker.release();
  }
  await alive();
});

await new Promise((resolve) => setTimeout(resolve, 200));
assert.deepEqual(strayRejections, [], "no promise may be left unhandled");
console.log(`HTTP error contract: ${passed} passed`);
server.close();
server.closeAllConnections();
await pool.end();
