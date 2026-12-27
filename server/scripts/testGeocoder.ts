/** The shared queue to the address provider and its limits. Needs neither a database nor the network. */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import express, { type ErrorRequestHandler } from "express";
import type { AuthedRequest } from "../src/auth/middleware.js";

const INTERVAL_MS = 100;
const asked: Array<{ query: string; at: number }> = [];
const provider = http.createServer((req, res) => {
  const query = new URL(req.url ?? "/", "http://provider.test").searchParams.get("q") ?? "";
  asked.push({ query, at: Date.now() });
  res.setHeader("content-type", "application/json");
  if (query === "Nowhere") return res.end("[]");
  if (query === "Broken") return res.end(JSON.stringify([{ lat: "0", lon: "0", display_name: query }]));
  return res.end(JSON.stringify([{ lat: "52.23", lon: "21.01", display_name: query }]));
});
await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
process.env.NOMINATIM_BASE = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
process.env.GEOCODER_MIN_INTERVAL_MS = String(INTERVAL_MS);
process.env.GEOCODER_MAX_WAIT_MS = "350";
process.env.DATABASE_URL ??= "postgres://unused:unused@127.0.0.1:9/unused";

const { geocodeSearch } = await import("../src/lib/geocoder.js");
const { resolveGuestDeparture } = await import("../src/guestPlanner/service.js");
const { geocodeRouter } = await import("../src/routes/geocode.js");
const { resolveParticipantTravelPlace } = await import("../src/trips/participantTransport.js");
const { participantTransportRouter } = await import("../src/trips/routes/participantTransport.js");

// The first request of a process is slow and would shorten the distance to the second one.
await (await fetch(process.env.NOMINATIM_BASE)).text();
asked.length = 0;

// The guest planner asks through the same queue, and equal questions are asked once.
const departure = async (label: string) =>
  (await resolveGuestDeparture({ departure: { label } } as Parameters<typeof resolveGuestDeparture>[0])).departure;
const [warsaw, vilnius, again] = await Promise.all([departure("Warsaw"), departure("Vilnius"), departure("Warsaw")]);
assert.deepEqual([warsaw!.lat, warsaw!.lng, vilnius!.lat, again!.lat], [52.23, 21.01, 52.23, 52.23]);
assert.deepEqual(asked.map(({ query }) => query).sort(), ["Vilnius", "Warsaw"]);
assert.ok(asked[1]!.at - asked[0]!.at >= INTERVAL_MS - 10, "requests keep the distance that the provider asks for");
assert.equal((await departure("Nowhere")).lat, undefined);
assert.equal((await departure("Broken")).lat, undefined);

// Many lookups at once: the ones that would wait too long are refused at once, the queue stays short.
await sleep(INTERVAL_MS);
const startedAt = Date.now();
let refusedAfter = 0;
const answers = await Promise.all(Array.from({ length: 30 }, async (_, index) => {
  const answer = await geocodeSearch(`Place ${index}`, { allowOutsideBelarus: true });
  if (answer.reason === "upstream-busy") refusedAfter = Math.max(refusedAfter, Date.now() - startedAt);
  return answer;
}));
const served = answers.filter((answer) => answer.ok).length;
assert.ok(served >= 3 && served <= 5, `served ${served}`);
assert.equal(answers.filter((answer) => answer.reason === "upstream-busy").length, 30 - served);
assert.ok(refusedAfter < 350, `refused after ${refusedAfter} ms`);
const busy = Array.from({ length: 5 }, (_, index) => geocodeSearch(`Late ${index}`, { allowOutsideBelarus: true }));
await assert.rejects(resolveParticipantTravelPlace("Gdansk"), (error: { status?: number }) => error.status === 503);
await Promise.all(busy);
await sleep(INTERVAL_MS);
assert.equal((await geocodeSearch("Gdansk", { allowOutsideBelarus: true })).ok, true, "the queue works again afterwards");

// One visitor gets a part of the lookups; answers from the cache do not count.
const app = express();
app.set("trust proxy", 1);
app.use(geocodeRouter);
app.use((req: AuthedRequest, _res, next) => {
  req.user = { sub: req.get("x-test-user")! } as AuthedRequest["user"];
  next();
});
app.use("/trips/:tripId/participant-transport", participantTransportRouter);
// There is no database here: a request that passed the limit ends as an error.
app.use(((_error, _req, res, _next) => { res.status(500).json({}); }) as ErrorRequestHandler);
const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const lookup = async (visitor: string, place: string) => {
  const response = await fetch(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/geocode?allowOutsideBelarus=1&q=${encodeURIComponent(place)}`,
    { headers: { "x-forwarded-for": visitor } },
  );
  return { status: response.status, body: await response.json() as { ok?: boolean; error?: string } };
};
for (let index = 0; index < 30; index += 1) assert.equal((await lookup("192.0.2.1", "Warsaw")).status, 200);
const statuses = await Promise.all(Array.from({ length: 25 }, async (_, index) => (await lookup("192.0.2.1", `Street ${index}`)).status));
assert.equal(statuses.filter((status) => status === 200).length, 20);
assert.equal(statuses.filter((status) => status === 429).length, 5);
await sleep(INTERVAL_MS * 5);
const other = await lookup("192.0.2.2", "Krakow");
assert.deepEqual([other.status, other.body.ok], [200, true], "another visitor is served");

// A member's travel plan asks the same queue, so one person gets a part of it too, whatever the trip.
const askAs = async (user: string, method: string, path: string) => (await fetch(
  `http://127.0.0.1:${(server.address() as AddressInfo).port}/trips/${path}`,
  { method, headers: { "x-test-user": user, "x-forwarded-for": "192.0.2.3" } },
)).status;
const memberStatuses = [];
for (let index = 0; index < 22; index += 1) {
  memberStatuses.push(await askAs("anna", ...(index % 2
    ? ["GET", `trip-${index}/participant-transport/geocode?q=Lodz`] as const
    : ["PUT", `trip-${index}/participant-transport/member`] as const)));
}
assert.equal(memberStatuses.filter((status) => status === 429).length, 2);
assert.notEqual(await askAs("boris", "GET", "trip-1/participant-transport/geocode?q=Lodz"), 429, "another member is served");

server.close();
provider.close();
console.log("geocoder queue and limits: all checks passed");
process.exit(0);
