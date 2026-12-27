/** Public timetable lookups: one station list for everybody and limits per visitor. Needs neither a database nor the network. */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

process.env.YANDEX_RASP_API_KEY = "test-key";
const realFetch = globalThis.fetch;
const asked: URL[] = [];
let listIsDown = true;
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  asked.push(url);
  if (url.pathname.endsWith("/stations_list/")) {
    if (listIsDown) return Response.json({}, { status: 500 });
    return Response.json({ countries: [{ regions: [{ settlements: [
      { title: "Без кода", codes: {}, stations: [{ title: "Вокзал", codes: {} }] },
      { title: "Минск", codes: { yandex_code: "c157" } },
      { title: "Брест", codes: {}, stations: [{ title: "Склад", codes: {} }, { title: "Брест-Центральный", codes: { yandex: "s96" } }] },
    ] }] }] });
  }
  return Response.json({ segments: [{ thread: { title: "Минск — Брест", number: "701Б", transport_type: "train" }, departure: "2026-08-01T08:00:00", arrival: "2026-08-01T11:00:00", duration: 10_800 }] });
}) as typeof fetch;
const downloads = () => asked.filter((url) => url.pathname.endsWith("/stations_list/")).length;
const searches = () => asked.filter((url) => url.pathname.endsWith("/search/"));

const { transportRouter } = await import("../src/routes/transport.js");
const app = express();
app.set("trust proxy", 1);
app.use(transportRouter);
const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const lookup = async (visitor: string, params: Record<string, string>) => {
  const response = await realFetch(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/yandex/route?${new URLSearchParams(params)}`,
    { headers: { "x-forwarded-for": visitor } },
  );
  return { status: response.status, body: await response.json() as { options: Array<{ number: string }>; error?: string } };
};

// A failed download is not repeated by the next visitors, and its answer is not kept for the pair of cities.
const realNow = Date.now;
assert.equal((await lookup("192.0.2.1", { from: "Минск", to: "Брест" })).status, 404);
assert.equal((await lookup("192.0.2.1", { from: "Минск", to: "Гродно" })).status, 404);
assert.equal(downloads(), 1);
listIsDown = false;
Date.now = () => realNow() + 3 * 60 * 1000;
asked.length = 0;

// Any number of cities needs one download, also when the first requests arrive together.
const [route, ...others] = await Promise.all([
  lookup("192.0.2.1", { from: "Минск", to: "Брест" }),
  ...Array.from({ length: 12 }, (_, index) => lookup("192.0.2.1", { from: `City ${index}`, to: "Брест" })),
]);
assert.deepEqual([route!.status, route!.body.options[0]?.number], [200, "701Б"]);
assert.ok(others.every(({ status }) => status === 404));
assert.equal(downloads(), 1);
assert.deepEqual(searches().map((url) => [url.searchParams.get("from"), url.searchParams.get("to")]), [["c157", "s96"]]);

// Only known kinds of transport reach the provider, and a very long name is refused.
await lookup("192.0.2.2", { from: "Минск", to: "Брест", transportTypes: "bus, spaceship,train" });
assert.equal(searches().at(-1)!.searchParams.get("transport_types"), "bus,train");
assert.equal((await lookup("192.0.2.2", { from: "Минск", to: "Б".repeat(200) })).status, 400);

// One visitor cannot spend the quota of everybody.
const statuses = await Promise.all(Array.from({ length: 25 }, async () => (await lookup("192.0.2.3", { from: "Минск", to: "Брест" })).status));
assert.equal(statuses.filter((status) => status === 429).length, 5);
assert.equal((await lookup("192.0.2.4", { from: "Минск", to: "Брест" })).status, 200, "another visitor is served");

server.close();
console.log("transport schedule: station list, limits and parameters passed");
process.exit(0);
