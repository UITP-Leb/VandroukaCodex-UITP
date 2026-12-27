/**
 * The calendar and the route of a trip agree on places, order and transport,
 * and a calendar opened earlier cannot undo the work of another member.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env.JWT_SECRET ??= "trip-calendar-test-secret-0123456789";
process.env.SERVICE_TOKEN ??= "trip-calendar-test-token-0123456789";

const { createApp } = await import("../src/app.js");
const { signAccess } = await import("../src/auth/jwt.js");
const { pool, query } = await import("../src/db.js");
const { defaultTripCreationState } = await import("../src/trips/creationState.js");
const { CALENDAR_EVENT_TYPES } = await import("../src/trips/calendarEventTypes.js");

const server = http.createServer(createApp(["http://localhost:3000"]));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trips`;

const tripId = randomUUID();
const owner = randomUUID();
const token = signAccess({ sub: owner, email: `${owner}@example.test` } as Parameters<typeof signAccess>[0]);

type Reply = { status: number; body: any };
async function call(method: string, path: string, body?: unknown): Promise<Reply> {
  const response = await fetch(`${base}/${tripId}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

// Four real addresses of Minsk: the first three are less than two kilometres apart, the park is not.
const PLACES = [
  { id: `cal-a-${tripId}`, name: "Museum", lat: 53.9006, lng: 27.559 },
  { id: `cal-b-${tripId}`, name: "Theatre", lat: 53.9046, lng: 27.5615 },
  { id: `cal-c-${tripId}`, name: "Market", lat: 53.9086, lng: 27.5665 },
  { id: `cal-far-${tripId}`, name: "Park", lat: 53.8475, lng: 27.5795 },
] as const;
const [museum, theatre, market, park] = PLACES;
/** A place nobody chose, next to the others and first in the catalogue. */
const NEIGHBOUR = { id: `cal-0-${tripId}`, name: "Neighbour", lat: 53.9007, lng: 27.5591 };

type Stop = { id: string; day: number; time: string; name: string; place_id: string | null };
type Leg = { mode: string; from_stop_id: string; to_stop_id: string; segments_json?: unknown };
type Event = { id: string; type: string; title: string; time?: string; date: string; lines: unknown[] };

const stop = (place: (typeof PLACES)[number], day: number, time: string) => ({
  id: place.id,
  placeId: place.id,
  type: "attraction",
  day,
  time,
  name: place.name,
  coordinates: [place.lat, place.lng],
});
const saveRoute = (stops: unknown[], legs: unknown[] = []) => call("PUT", "/route", { stops, legs });
const route = async () => (await call("GET", "/route")).body as { stops: Stop[]; legs: Leg[] };
const routeOrder = async () => (await route()).stops.map((item) => `${item.day} ${item.time} ${item.name}`);
const events = async () => {
  const reply = await call("GET", "/calendar");
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return (reply.body.days as Array<{ events: Event[] }>).flatMap((day) => day.events);
};
const calendarOrder = async () => (await events()).map((item) => `${item.date.slice(8)} ${item.time} ${item.title}`);
const eventOf = async (title: string) => {
  const found = (await events()).find((item) => item.title === title);
  assert.ok(found, `${title} is in the calendar`);
  return found;
};
const move = (event: Event, date: string, time: string, position = 0) => ({
  id: event.id,
  type: event.type,
  title: event.title,
  lines: event.lines,
  previous_date: event.date,
  previous_time: event.time ?? null,
  date,
  time,
  position,
});
const saveBatch = (items: unknown[], order?: string[]) => call("PUT", "/calendar/events/batch", { events: items, order });
const selections = async () =>
  (
    await query<{ catalog_location_id: string }>(
      "SELECT catalog_location_id FROM trip_location_selections WHERE trip_id = $1 ORDER BY position",
      [tripId]
    )
  ).map((row) => row.catalog_location_id);
async function sync() {
  const reply = await call("POST", "/calendar/sync-route");
  assert.deepEqual([reply.status, reply.body], [200, { synced: true }]);
}

let passed = 0;
async function check(name: string, body: () => Promise<void>) {
  await body();
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  await query(
    `INSERT INTO users (id, email, password_hash, name, is_verified, qa_paid_override)
     VALUES ($1, $2, 'not-a-login-hash', 'Organizer', true, true)`,
    [owner, `${owner}@example.test`]
  );
  const creationState = defaultTripCreationState();
  creationState.transport.preferredTransport = "train";
  await query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency, start_date, end_date, creation_state_json)
     VALUES ($1, $2, 'calendar', '', 'solo', 'active', 'BYN', '2027-05-10', '2027-05-14', $3::jsonb)`,
    [tripId, owner, JSON.stringify(creationState)]
  );
  await query("INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1, $2, 'organizer', 'ready')", [tripId, owner]);
  for (const place of [NEIGHBOUR, ...PLACES]) {
    await query(
      `INSERT INTO location_catalog (id, name_key, name, description_key, description, category, price, duration, image, lat, lng, is_active, content_status)
       VALUES ($1, '', $2, '', '', 'culture', '', '', '', $3, $4, true, 'published')`,
      [place.id, place.name, place.lat, place.lng]
    );
  }

  await check("the database keeps every kind of event the API accepts", async () => {
    for (const type of CALENDAR_EVENT_TYPES) {
      const id = `cal-manual-${type}-${tripId}`;
      const reply = await call("PUT", "/calendar/events", { id, date: "2027-05-14", type, title: type, time: "10:00", lines: [] });
      assert.equal(reply.status, 200, `${type}: ${JSON.stringify(reply.body)}`);
      assert.equal((await eventOf(type)).type, type);
      assert.equal((await call("DELETE", `/calendar/events/${id}`)).status, 204);
    }
  });

  await check("a calendar edit changes the order of the chosen places and never the choice", async () => {
    for (const place of [museum, theatre, market]) {
      const reply = await call("POST", "/locations/selections", { catalog_location_id: place.id });
      assert.equal(reply.status, 201, JSON.stringify(reply.body));
    }
    assert.equal((await saveRoute([stop(museum, 1, "09:30"), stop(theatre, 1, "12:00"), stop(market, 1, "15:00")])).status, 200);
    await sync();
    assert.deepEqual(await selections(), [museum.id, theatre.id, market.id]);

    assert.equal((await saveBatch([move(await eventOf("Museum"), "2027-05-10", "17:00")])).status, 200);
    await sync();
    assert.deepEqual(await selections(), [theatre.id, market.id, museum.id]);
    assert.deepEqual(await routeOrder(), ["1 12:00 Theatre", "1 15:00 Market", "1 17:00 Museum"]);
  });

  await check("events and route points follow the clock on every day", async () => {
    const saved = await saveRoute([
      stop(museum, 1, "10:00"),
      stop(theatre, 2, "09:30"),
      stop(market, 2, "12:00"),
      stop(park, 2, "15:00"),
    ]);
    assert.equal(saved.status, 200);
    // The page sends the place of the event inside its day.
    assert.equal((await saveBatch([move(await eventOf("Market"), "2027-05-11", "18:00", 2)])).status, 200);
    await sync();
    assert.deepEqual(await calendarOrder(), ["10 10:00 Museum", "11 09:30 Theatre", "11 15:00 Park", "11 18:00 Market"]);
    assert.deepEqual(await routeOrder(), ["1 10:00 Museum", "2 09:30 Theatre", "2 15:00 Park", "2 18:00 Market"]);

    const dinner = { id: `cal-manual-dinner-${tripId}`, date: "2027-05-11", type: "restaurant", title: "Dinner", time: "21:00", lines: [], position: 3 };
    assert.equal((await call("PUT", "/calendar/events", dinner)).status, 200);
    assert.deepEqual((await calendarOrder()).slice(-2), ["11 18:00 Market", "11 21:00 Dinner"]);
    assert.equal((await call("DELETE", `/calendar/events/${dinner.id}`)).status, 204);
  });

  await check("events that start together keep the order the visitor sees", async () => {
    const stops = [stop(market, 3, "17:30"), stop(theatre, 3, "17:30"), stop(museum, 3, "17:30")];
    assert.equal((await saveRoute(stops)).status, 200);
    assert.deepEqual(await calendarOrder(), ["12 17:30 Market", "12 17:30 Theatre", "12 17:30 Museum"]);
    const [first, second, third] = await events();
    const reply = await saveBatch([move(third!, "2027-05-12", "17:30")], [third!.id, first!.id, second!.id]);
    assert.equal(reply.status, 200);
    await sync();
    assert.deepEqual(await calendarOrder(), ["12 17:30 Museum", "12 17:30 Market", "12 17:30 Theatre"]);
    assert.deepEqual(await routeOrder(), ["3 17:30 Museum", "3 17:30 Market", "3 17:30 Theatre"]);
  });

  await check("new neighbours in the route get the transport of the trip", async () => {
    const stops = [stop(museum, 1, "09:30"), stop(theatre, 1, "12:00"), stop(park, 1, "15:00"), stop(market, 1, "17:00")];
    const segments = [{ type: "train", number: "701Б" }];
    const legs = [
      { fromStopId: museum.id, toStopId: theatre.id, mode: "bus", duration: "", distance: "", segments },
      { fromStopId: theatre.id, toStopId: park.id, mode: "walk", duration: "", distance: "" },
      { fromStopId: park.id, toStopId: market.id, mode: "walk", duration: "", distance: "" },
    ];
    assert.equal((await saveRoute(stops, legs)).status, 200);
    assert.equal((await saveBatch([move(await eventOf("Market"), "2027-05-10", "13:00")])).status, 200);
    await sync();
    const { stops: next, legs: nextLegs } = await route();
    assert.deepEqual(next.map((item) => item.name), ["Museum", "Theatre", "Market", "Park"]);
    // Kept as chosen, a short walk, and the preferred train for the long way.
    assert.deepEqual(nextLegs.map((leg) => leg.mode), ["bus", "walk", "train"]);
    assert.deepEqual(nextLegs.map((leg) => leg.segments_json ?? null), [segments, null, null]);
  });

  await check("a calendar opened earlier does not undo another member's work", async () => {
    assert.equal((await saveRoute([stop(museum, 1, "09:30"), stop(theatre, 1, "15:00")])).status, 200);
    const dinner = { id: `cal-manual-late-${tripId}`, date: "2027-05-10", type: "restaurant", title: "Dinner", time: "19:00", lines: [] };
    assert.equal((await call("PUT", "/calendar/events", dinner)).status, 200);
    const [oldMuseum, oldTheatre, oldDinner] = await events();

    assert.equal((await saveBatch([move(oldTheatre!, "2027-05-10", "18:00")])).status, 200);
    assert.equal((await call("DELETE", `/calendar/events/${oldDinner!.id}`)).status, 204);
    const expected = ["10 09:30 Museum", "10 18:00 Theatre"];
    assert.deepEqual(await calendarOrder(), expected);

    for (const stale of [[move(oldDinner!, "2027-05-11", "19:00")], [move(oldMuseum!, "2027-05-10", "15:00"), move(oldTheatre!, "2027-05-10", "09:30")]]) {
      const reply = await saveBatch(stale);
      assert.deepEqual([reply.status, reply.body.code], [409, "CALENDAR_STALE"]);
      assert.deepEqual(await calendarOrder(), expected);
    }
    // An untouched neighbour may still be moved: only the changed event is sent.
    assert.equal((await saveBatch([move(oldMuseum!, "2027-05-11", "09:30")])).status, 200);
    assert.deepEqual(await calendarOrder(), ["10 18:00 Theatre", "11 09:30 Museum"]);

    // A point that left the route cannot be moved, and the visitor learns about it.
    assert.equal((await saveRoute([stop(theatre, 1, "15:00")])).status, 200);
    const gone = { ...move(oldMuseum!, "2027-05-12", "09:30"), id: `cal-stop-${tripId}-${randomUUID()}` };
    for (const reply of [await saveBatch([gone]), await call("PUT", "/calendar/events", gone)]) {
      assert.deepEqual([reply.status, reply.body.code], [409, "CALENDAR_STALE"]);
    }
    assert.deepEqual(await calendarOrder(), ["10 15:00 Theatre"]);
  });

  await check("a route point stays inside the trip dates and reading the calendar changes nothing", async () => {
    for (const day of [6, 0, -3]) {
      const reply = await saveRoute([stop(museum, 1, "09:30"), stop(theatre, day, "12:00")]);
      assert.deepEqual([reply.status, reply.body.code], [409, "ROUTE_DAY_OUT_OF_RANGE"], `day ${day}`);
    }
    assert.deepEqual(await routeOrder(), ["1 15:00 Theatre"]);
    assert.equal((await saveRoute([stop(museum, 1, "09:30"), stop(theatre, 5, "12:00")])).status, 200);

    // A trip shortened elsewhere may already hold such a point: it is not rebuilt on every read and does not block edits.
    await query("UPDATE trips SET end_date = '2027-05-12' WHERE id = $1", [tripId]);
    assert.deepEqual(await calendarOrder(), ["10 09:30 Museum", "14 12:00 Theatre"]);
    await query("DELETE FROM calendar_events WHERE trip_id = $1 AND date > '2027-05-12'", [tripId]);
    const versions = () => query("SELECT id, xmin::text AS version FROM calendar_events WHERE trip_id = $1 ORDER BY id", [tripId]);
    const before = await versions();
    for (let read = 0; read < 3; read += 1) assert.deepEqual(await calendarOrder(), ["10 09:30 Museum"]);
    assert.deepEqual(await versions(), before);
    const { stops } = await route();
    const current = stops.map((item) => ({ ...stop(item.name === "Museum" ? museum : theatre, item.day, item.time), id: item.id }));
    assert.equal((await saveRoute(current)).status, 200);
    await query("UPDATE trips SET end_date = '2027-05-14' WHERE id = $1", [tripId]);
  });

  await check("only stops people can see keep a trip from becoming shorter", async () => {
    const shorten = () => call("PATCH", "", { startDate: "2027-05-10", endDate: "2027-05-12" });
    assert.equal((await saveRoute([stop(museum, 1, "09:30"), stop(theatre, 4, "12:00")])).status, 200);
    const refused = await shorten();
    assert.deepEqual([refused.status, refused.body.code], [409, "TRIP_DATES_ROUTE_CONFLICT"]);
    // Trips of earlier versions hold placeholders of this kind on their other days.
    const placeholders = [
      { ...stop(theatre, 4, "12:00"), type: "free-day", placeId: null },
      { ...stop(market, 5, "21:00"), type: "accommodation", placeId: null, requiresUserChoice: true },
    ];
    const saved = await saveRoute([stop(museum, 1, "09:30"), ...placeholders]);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(await routeOrder(), ["1 09:30 Museum"]);
    const shorter = await shorten();
    assert.equal(shorter.status, 200, JSON.stringify(shorter.body));
    assert.deepEqual(await calendarOrder(), ["10 09:30 Museum"]);
  });

  console.log(`${passed} passed`);
} finally {
  await pool.query("DELETE FROM trips WHERE id = $1", [tripId]);
  await pool.query("DELETE FROM location_catalog WHERE id = ANY($1::text[])", [[NEIGHBOUR.id, ...PLACES.map((place) => place.id)]]);
  await pool.query("DELETE FROM users WHERE id = $1", [owner]);
  server.close();
  server.closeAllConnections();
  await pool.end();
}
