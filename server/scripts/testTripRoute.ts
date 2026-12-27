/**
 * The chosen places, the route and the calendar of a trip stay one consistent
 * state while several people change them, leave the trip or delete it.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env.JWT_SECRET ??= "trip-route-test-secret-0123456789";
process.env.SERVICE_TOKEN ??= "trip-route-test-token-0123456789";

const { createApp } = await import("../src/app.js");
const { signAccess } = await import("../src/auth/jwt.js");
const { pool, query, queryOne } = await import("../src/db.js");
const { defaultTripCreationState } = await import("../src/trips/creationState.js");
const { fetchTripContext } = await import("../src/rag/tripContext.js");
const { backfillMissingRoutesFromSelections } = await import("../src/trips/routeFromSelections.js");
const { hub } = await import("../src/ws/hub.js");
const { toDateKey } = await import("../src/lib/dates.js");

const server = http.createServer(createApp(["http://localhost:3000"]));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

const tag = randomUUID().slice(0, 8);
const [owner, member, leaver] = [randomUUID(), randomUUID(), randomUUID()] as [string, string, string];
const users = [owner, member, leaver];
const trips: string[] = [];
const place = (name: string) => `route-${tag}-${name}`;
const PLACES: Array<[name: string, lat: number, lng: number, fee: number | null]> = [
  ["minsk", 53.9006, 27.559, null],
  ["mir", 53.4513, 26.4729, null],
  ["brest", 52.0976, 23.7341, null],
  ["nesvizh", 53.2226, 26.6923, null],
  ["polotsk", 55.4879, 28.7856, null],
  ["museum", 53.905, 27.55, 34],
];

type Reply = { status: number; body: any };
async function call(user: string, method: string, path: string, body?: unknown): Promise<Reply> {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${signAccess({ sub: user, email: `${user}@example.test` } as Parameters<typeof signAccess>[0])}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function newTrip(creationState: unknown = null): Promise<string> {
  const id = randomUUID();
  trips.push(id);
  await query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency, start_date, end_date, creation_state_json)
     VALUES ($1, $2, 'route', '', 'group', 'active', 'BYN', '2027-05-10', '2027-05-16', $3::jsonb)`,
    [id, owner, creationState ? JSON.stringify(creationState) : null]
  );
  for (const [index, user] of users.entries()) {
    await query("INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1, $2, $3, 'ready')", [
      id,
      user,
      index === 0 ? "organizer" : "member",
    ]);
  }
  return id;
}

async function membership(tripId: string, user: string): Promise<string> {
  const row = await queryOne<{ membership_id: string }>(
    "SELECT membership_id FROM trip_members WHERE trip_id = $1 AND user_id = $2",
    [tripId, user]
  );
  return row!.membership_id;
}

const chosen = async (tripId: string) => (await call(owner, "GET", `/trips/${tripId}/locations`)).body.selected as any[];
const route = async (tripId: string) => (await call(owner, "GET", `/trips/${tripId}/route`)).body;
const schedule = (value: any) => value.stops.map((stop: any) => `${stop.id} ${stop.day} ${stop.time}`);
const ways = (value: any) => value.legs.map((leg: any) => `${leg.fromStopId} ${leg.mode} ${leg.toStopId} ${leg.duration}`);
const choose = (tripId: string, names: string[]) =>
  call(owner, "PUT", `/trips/${tripId}/locations/selections`, { locationIds: names.map(place) });
const add = (user: string, tripId: string, name: string, extra: object = {}) =>
  call(user, "POST", `/trips/${tripId}/locations/selections`, { catalogLocationId: place(name), ...extra });
const remove = async (user: string, tripId: string, name: string) => {
  const selection = (await chosen(tripId)).find((item) => item.id === place(name));
  return call(user, "DELETE", `/trips/${tripId}/locations/selections/${selection.selectionId}?revision=${selection.revision}`);
};

let passed = 0;
async function check(name: string, body: () => Promise<void>) {
  await body();
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  for (const [index, id] of users.entries()) {
    await query(
      `INSERT INTO users (id, email, password_hash, name, is_verified, qa_paid_override)
       VALUES ($1, $2, 'not-a-login-hash', $3, true, true)`,
      [id, `${id}@example.test`, `Route member ${index}`]
    );
  }
  for (const [name, lat, lng, fee] of PLACES) {
    await query(
      `INSERT INTO location_catalog (id, name_key, name, name_ru, description_key, description, category, rating, price, duration,
                                     image, lat, lng, entry_fee, entry_fee_source_reference, content_status, is_active)
       VALUES ($1, 'k', $2, $2, 'k', 'd', 'culture', 0, '', '', '', $3, $4, $5, $6, 'published', true)`,
      [place(name), name, lat, lng, fee, fee === null ? null : "ticket office"]
    );
  }

  await check("a few places are spread over the days of a long trip", async () => {
    const tripId = await newTrip();
    assert.equal((await choose(tripId, ["minsk", "mir", "brest"])).status, 200);
    assert.deepEqual((await route(tripId)).stops.map((stop: any) => stop.day), [1, 4, 7]);
  });

  await check("choosing, marking and removing a place leaves the rest of the route alone", async () => {
    const tripId = await newTrip();
    await choose(tripId, ["minsk", "mir", "brest"]);
    const built = await route(tripId);
    const [minsk, mir, brest] = built.stops;
    const edited = await call(owner, "PUT", `/trips/${tripId}/route`, {
      stops: [
        minsk,
        { ...mir, day: 2, time: "15:20" },
        { id: "own-stop", type: "custom", day: 3, time: "11:10", name: "Grandmother", coordinates: [53.13, 26.01], source: "user-choice" },
        brest,
      ],
      legs: [
        { fromStopId: minsk.id, toStopId: mir.id, mode: "train", duration: "-", distance: "-" },
        { fromStopId: mir.id, toStopId: "own-stop", mode: "bus", duration: "-", distance: "-" },
        { fromStopId: "own-stop", toStopId: brest.id, mode: "bus", duration: "-", distance: "-" },
      ],
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    const before = edited.body;

    const added = await add(member, tripId, "polotsk");
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const grown = await route(tripId);
    const stop = grown.stops.find((item: any) => item.placeId === place("polotsk"));
    assert.ok(stop, "the new place is in the route");
    assert.ok(stop.day >= 1 && stop.day <= 7);
    const others = { stops: grown.stops.filter((item: any) => item !== stop) };
    assert.deepEqual(schedule(others), schedule(before));
    assert.deepEqual(grown.legs.map((leg: any) => leg.mode).slice(0, 3), ["train", "bus", "bus"]);
    assert.equal(grown.legs.length, grown.stops.length - 1);
    const calendar = await call(owner, "GET", `/trips/${tripId}/calendar`);
    assert.ok(JSON.stringify(calendar.body).includes("Grandmother"), "own stops stay in the calendar");

    const mirSelection = (await chosen(tripId)).find((item) => item.id === place("mir"));
    const marked = await call(member, "PATCH", `/trips/${tripId}/locations/selections/${mirSelection.selectionId}`, {
      revision: mirSelection.revision,
      assignedMembershipIds: [...mirSelection.assignedMembershipIds, await membership(tripId, member)],
    });
    assert.equal(marked.status, 200, JSON.stringify(marked.body));
    assert.equal((await route(tripId)).revision, grown.revision);

    assert.equal((await remove(member, tripId, "polotsk")).status, 204);
    const after = await route(tripId);
    assert.deepEqual(schedule(after), schedule(before));
    assert.deepEqual(ways(after), ways(before));

    // A stop in the middle leaves: its neighbours are linked again.
    assert.equal((await remove(owner, tripId, "mir")).status, 204);
    const joined = await route(tripId);
    assert.deepEqual(joined.stops.map((item: any) => item.name), ["minsk", "Grandmother", "brest"]);
    assert.deepEqual(joined.legs.map((leg: any) => [leg.fromStopId, leg.toStopId]), [
      [joined.stops[0].id, joined.stops[1].id],
      [joined.stops[1].id, joined.stops[2].id],
    ]);
  });

  await check("a suggested place takes the wanted seat, any other goes to the end of the list", async () => {
    const tripId = await newTrip();
    await choose(tripId, ["minsk", "mir", "brest"]);
    const before = await route(tripId);
    assert.equal((await add(owner, tripId, "nesvizh", { position: 2 })).status, 201);
    const grown = await route(tripId);
    assert.deepEqual(grown.stops.map((stop: any) => stop.name), ["minsk", "mir", "nesvizh", "brest"]);
    assert.deepEqual(schedule({ stops: grown.stops.filter((stop: any) => stop.name !== "nesvizh") }), schedule(before));
    assert.deepEqual((await chosen(tripId)).map((item) => item.name), ["minsk", "mir", "nesvizh", "brest"]);

    // The saved positions now have a gap; the next place still comes last.
    await remove(owner, tripId, "minsk");
    await remove(owner, tripId, "mir");
    assert.equal((await add(owner, tripId, "polotsk")).status, 201);
    assert.deepEqual((await chosen(tripId)).map((item) => item.name), ["nesvizh", "brest", "polotsk"]);
  });

  await check("own points and chosen places share the limit of the free plan", async () => {
    const tripId = await newTrip();
    const setPaid = (isPaid: boolean) => query("UPDATE users SET qa_paid_override = $1 WHERE id = $2", [isPaid, owner]);
    await setPaid(false);
    try {
      const stops = [1, 2, 3, 4].map((day) => ({
        id: `own-${day}`, type: "custom", day, time: "10:00", name: `Own ${day}`, coordinates: [53.13, 26.01], source: "user-choice",
      }));
      assert.equal((await call(owner, "PUT", `/trips/${tripId}/route`, { stops, legs: [] })).status, 200);
      assert.equal((await add(owner, tripId, "minsk")).status, 201);
      const refused = await add(owner, tripId, "mir");
      assert.equal(refused.status, 402, JSON.stringify(refused.body));
      assert.equal(refused.body.code, "ROUTE_POINT_LIMIT");
      // A place somebody else has chosen adds no point: the page only has to learn about it.
      assert.equal((await add(owner, tripId, "minsk")).body.code, "ACTIVITY_DUPLICATE");
      // The route stays within the limit, so it can still be edited.
      const current = await route(tripId);
      assert.equal(current.stops.length, 5);
      assert.equal((await call(owner, "PUT", `/trips/${tripId}/route`, current)).status, 200);

      const replace = (names: string[]) =>
        call(owner, "PUT", `/trips/${tripId}/locations/selections`, { location_ids: names.map(place), source: "onboarding" });
      const longer = await replace(["minsk", "mir"]);
      assert.deepEqual([longer.status, longer.body.code], [402, "ROUTE_POINT_LIMIT"]);
      assert.deepEqual((await chosen(tripId)).map((item) => item.name), ["minsk"]);
      assert.equal((await replace(["mir"])).status, 200);
      assert.deepEqual((await route(tripId)).stops.map((stop: any) => stop.name).sort(), ["Own 1", "Own 2", "Own 3", "Own 4", "mir"]);
    } finally {
      await setPaid(true);
    }
  });

  await check("a route that outgrew the free plan can be edited and shortened, but not extended", async () => {
    const tripId = await newTrip();
    const setPaid = (isPaid: boolean) => query("UPDATE users SET qa_paid_override = $1 WHERE id = $2", [isPaid, owner]);
    const own = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `own-${index}`, type: "custom", day: 1, time: `1${index}:00`, name: `Own ${index}`, coordinates: [53.13, 26.01], source: "user-choice",
      }));
    const save = (stops: unknown[]) => call(owner, "PUT", `/trips/${tripId}/route`, { stops, legs: [] });
    assert.equal((await save(own(8))).status, 200);
    await setPaid(false);
    try {
      const { stops } = await route(tripId);
      assert.equal((await save([...stops].reverse())).status, 200);
      assert.equal((await save(stops.slice(1))).status, 200);
      const longer = await save(own(8));
      assert.deepEqual([longer.status, longer.body.code, longer.body.maxRoutePoints], [402, "ROUTE_POINT_LIMIT", 5]);
      assert.equal((await route(tripId)).stops.length, 7);
      assert.equal((await save(stops.slice(0, 4))).status, 200);
      assert.equal((await save(own(6))).status, 402);
      assert.equal((await save(own(5))).status, 200);
    } finally {
      await setPaid(true);
    }
  });

  await check("a stop without a name is named in the language of its author, a real name stays", async () => {
    const tripId = await newTrip();
    const stops = ["", "Untitled", "Кафе Unknown Pleasures"].map((name, index) => ({
      id: `own-${index}`, type: index === 1 ? "restaurant" : "custom", day: 2, time: `1${index}:00`, name, coordinates: [53.13, 26.01], source: "user-choice",
    }));
    const names = async () => {
      const saved = await call(owner, "PUT", `/trips/${tripId}/route`, { stops, legs: [] });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      return saved.body.stops.map((stop: any) => stop.name);
    };
    assert.deepEqual(await names(), ["Точка маршрута 1", "Питание, день 2", "Кафе Unknown Pleasures"]);
    await query("UPDATE users SET profile_json = '{\"language\":\"en\"}' WHERE id = $1", [owner]);
    assert.deepEqual(await names(), ["Route stop 1", "Meal stop, day 2", "Кафе Unknown Pleasures"]);
  });

  await check("a trip without chosen dates stays on the days of its first content", async () => {
    // A new trip gets real dates, a trip of an earlier version still has relative ones.
    assert.match(String(defaultTripCreationState().travelDates.departureDate), /^\d{4}-\d{2}-\d{2}$/);
    const travelDates = { departureDate: "auto +7 days", returnDate: "auto +14 days", flexibleDates: false };
    const inDays = (days: number) => toDateKey(new Date(Date.now() + days * 86_400_000));
    const dates = (tripId: string) =>
      queryOne<{ start: string | null; end: string | null }>(
        `SELECT start_date::text AS start, end_date::text AS "end" FROM trips WHERE id = $1`,
        [tripId]
      );
    const undated = async () => {
      const tripId = await newTrip(defaultTripCreationState({ travelDates }));
      await query("UPDATE trips SET start_date = NULL, end_date = NULL WHERE id = $1", [tripId]);
      return tripId;
    };
    const event = (date: string) => ({ date, type: "activity", title: "Walk", time: "10:00", lines: [] });

    const withEvent = await undated();
    assert.equal((await call(owner, "PUT", `/trips/${withEvent}/calendar/events`, event(inDays(1)))).status, 409);
    assert.deepEqual(await dates(withEvent), { start: null, end: null });
    assert.equal((await call(owner, "PUT", `/trips/${withEvent}/calendar/events`, event(inDays(7)))).status, 200);
    assert.deepEqual(await dates(withEvent), { start: inDays(7), end: inDays(14) });

    const withStop = await undated();
    const stop = { id: "own", type: "custom", day: 1, time: "10:00", name: "Own", coordinates: [53.13, 26.01], source: "user-choice" };
    assert.equal((await call(owner, "PUT", `/trips/${withStop}/route`, { stops: [stop], legs: [] })).status, 200);
    assert.deepEqual(await dates(withStop), { start: inDays(7), end: inDays(14) });
  });

  await check("a new order of places moves them between the existing days", async () => {
    const tripId = await newTrip();
    await choose(tripId, ["minsk", "mir", "brest"]);
    const before = await route(tripId);
    assert.equal((await choose(tripId, ["brest", "mir", "minsk"])).status, 200);
    const after = await route(tripId);
    assert.deepEqual(after.stops.map((stop: any) => stop.name), ["brest", "mir", "minsk"]);
    assert.deepEqual(after.stops.map((stop: any) => stop.day), before.stops.map((stop: any) => stop.day));
    assert.equal(after.stops[2].id, before.stops[0].id);
  });

  await check("a route saved from an outdated copy does not undo the work of others", async () => {
    const tripId = await newTrip();
    await choose(tripId, ["minsk", "mir", "brest"]);
    const opened = await route(tripId);
    assert.equal((await add(member, tripId, "polotsk")).status, 201);

    const stale = await call(owner, "PUT", `/trips/${tripId}/route`, opened);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "ROUTE_REVISION_CONFLICT");
    assert.equal(stale.body.route.stops.length, 4);
    assert.equal((await route(tripId)).stops.length, 4);

    const current = stale.body.route;
    current.stops[0].time = "10:45";
    const saved = await call(owner, "PUT", `/trips/${tripId}/route`, current);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.stops[0].time, "10:45");
    assert.notEqual(saved.body.revision, current.revision);
    // Somebody else's page keeps working with the ids it knows.
    assert.deepEqual(saved.body.stops.map((stop: any) => stop.id), current.stops.map((stop: any) => stop.id));
    assert.deepEqual(saved.body.legs.map((leg: any) => leg.id), current.legs.map((leg: any) => leg.id));

    // Ids of another trip are never taken over.
    const other = await newTrip();
    const copy = await call(owner, "PUT", `/trips/${other}/route`, { stops: saved.body.stops, legs: [] });
    assert.equal(copy.status, 200, JSON.stringify(copy.body));
    assert.ok(copy.body.stops.every((stop: any) => !saved.body.stops.some((item: any) => item.id === stop.id)));
    assert.equal((await route(tripId)).stops.length, 4);
  });

  await check("a place that has left the catalog does not block changes of the trip", async () => {
    const tripId = await newTrip();
    await choose(tripId, ["minsk", "mir", "brest"]);
    await query("UPDATE location_catalog SET content_status = 'draft' WHERE id = $1", [place("mir")]);
    try {
      const items = (await chosen(tripId)).reverse().map(({ selectionId, revision }) => ({ selectionId, revision }));
      const reordered = await call(owner, "POST", `/trips/${tripId}/locations/selections/reorder`, { items });
      assert.equal(reordered.status, 200, JSON.stringify(reordered.body));
      const synced = await call(owner, "POST", `/trips/${tripId}/calendar/sync-route`, {});
      assert.equal(synced.status, 200, JSON.stringify(synced.body));
      assert.equal((await route(tripId)).stops.length, 3);
      const empty = await newTrip();
      assert.equal((await add(owner, empty, "mir")).body.code, "ACTIVITY_CATALOG_INVALID");
    } finally {
      await query("UPDATE location_catalog SET content_status = 'published' WHERE id = $1", [place("mir")]);
    }
  });

  await check("a person who leaves takes their marks and their own places with them", async () => {
    const tripId = await newTrip();
    await choose(tripId, ["minsk"]);
    const leaverId = await membership(tripId, leaver);
    assert.equal((await add(leaver, tripId, "museum")).status, 201);
    const minsk = (await chosen(tripId)).find((item) => item.id === place("minsk"));
    const both = [...minsk.assignedMembershipIds, leaverId];
    const marked = await call(leaver, "PATCH", `/trips/${tripId}/locations/selections/${minsk.selectionId}`, {
      revision: minsk.revision,
      assignedMembershipIds: both,
    });
    assert.equal(marked.status, 200, JSON.stringify(marked.body));
    const fees = () => query("SELECT id FROM budget_expenses WHERE trip_id = $1 AND source_kind = 'activity'", [tripId]);
    assert.equal((await fees()).length, 1);

    assert.equal((await call(leaver, "POST", `/trips/${tripId}/leave`)).status, 204);
    const left = await chosen(tripId);
    assert.deepEqual(left.map((item) => item.id), [place("minsk")]);
    assert.deepEqual(left[0].assignedMembershipIds, minsk.assignedMembershipIds);
    assert.deepEqual((await route(tripId)).stops.map((stop: any) => stop.name), ["minsk"]);
    assert.equal((await fees()).length, 0);

    // A page opened before still sends the person who has left.
    await query("UPDATE trip_location_selections SET assigned_membership_ids = $1 WHERE trip_id = $2", [both, tripId]);
    const joined = await call(member, "PATCH", `/trips/${tripId}/locations/selections/${left[0].selectionId}`, {
      revision: left[0].revision,
      assignedMembershipIds: [...both, await membership(tripId, member)],
    });
    assert.equal(joined.status, 200, JSON.stringify(joined.body));
    assert.deepEqual(joined.body.selection.assigned_membership_ids, [
      ...minsk.assignedMembershipIds,
      await membership(tripId, member),
    ]);
    const stranger = await call(member, "PATCH", `/trips/${tripId}/locations/selections/${left[0].selectionId}`, {
      revision: joined.body.selection.revision,
      assignedMembershipIds: ["nobody"],
    });
    assert.equal(stranger.body.code, "ACTIVITY_ASSIGNEE_INVALID");

    // Trips from before this rule: the place of a departed person goes to the organizer.
    await query("UPDATE trip_location_selections SET assigned_membership_ids = $1 WHERE trip_id = $2", [[leaverId], tripId]);
    await pool.query(readFileSync(new URL("../migrations/111_trip_leftovers_cleanup.sql", import.meta.url), "utf8"));
    assert.deepEqual((await chosen(tripId))[0].assignedMembershipIds, [await membership(tripId, owner)]);
  });

  await check("places removed by the travellers are not restored later", async () => {
    const state = (onboardingCompleted: boolean) => {
      const { routePlanning } = defaultTripCreationState();
      const selectedRouteStops = [{ placeId: place("minsk") }, { placeId: place("mir") }];
      return defaultTripCreationState({ onboardingCompleted, routePlanning: { ...routePlanning, selectedRouteStops } });
    };
    const emptied = await newTrip(state(true));
    await choose(emptied, ["minsk", "mir"]);
    await remove(owner, emptied, "minsk");
    await remove(owner, emptied, "mir");
    const draft = await newTrip(state(false));
    const broken = await newTrip(state(true));
    await backfillMissingRoutesFromSelections();
    assert.equal((await route(emptied)).stops.length, 0);
    assert.equal((await chosen(emptied)).length, 0);
    assert.equal((await chosen(draft)).length, 0);
    assert.equal((await route(broken)).stops.length, 2);
  });

  await check("a new start of the trip does not keep the point of the previous one", async () => {
    const tripId = await newTrip(defaultTripCreationState({ onboardingCompleted: false }));
    const departure = async (departureLocation: object) => {
      const saved = await call(owner, "PATCH", `/trips/${tripId}/creation`, { departureLocation });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      const [row] = await query<{ value: Record<string, unknown> }>(
        "SELECT creation_state_json->'departureLocation' AS value FROM trips WHERE id = $1",
        [tripId]
      );
      return row!.value;
    };
    const found = { label: "Гродно", city: "Гродно", country: "", source: "geocode", lat: 53.67, lng: 23.81 };
    assert.deepEqual(await departure(found), found);
    const unknown = { label: "Гомелль", city: "Гомелль", country: "", source: "manual" };
    assert.deepEqual(await departure(unknown), unknown);
  });

  await check("the answers a route was built from are saved with the draft", async () => {
    const tripId = await newTrip(defaultTripCreationState({ onboardingCompleted: false }));
    const { routePlanning } = defaultTripCreationState();
    const saved = await call(owner, "PATCH", `/trips/${tripId}/creation`, {
      routePlanning: { ...routePlanning, routeBasis: "culture||53.9,27.6", routeEdited: true },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const [row] = await query<{ basis: string; edited: boolean }>(
      `SELECT creation_state_json->'routePlanning'->>'routeBasis' AS basis,
              (creation_state_json->'routePlanning'->>'routeEdited')::boolean AS edited
       FROM trips WHERE id = $1`,
      [tripId]
    );
    assert.deepEqual(row, { basis: "culture||53.9,27.6", edited: true });
  });

  await check("the catalog answers a wish by its words, a name before a description", async () => {
    for (const [name, title, description] of [["wish-text", "Усадьба", "Рядом работает зубропарк."], ["wish-name", "Зубропарк", "Описание."]]) {
      await query(
        `INSERT INTO location_catalog (id, name_key, name, name_ru, description_key, description, category, rating, price, duration,
                                       image, lat, lng, content_status, is_active)
         VALUES ($1, 'k', $2, $2, 'k', $3, 'culture', 0, '', '', '', 53.9, 27.56, 'published', true)`,
        [place(name!), title, description]
      );
    }
    const wished = async (wish: string) => {
      const reply = await call(owner, "GET", `/locations/catalog?limit=24&wish=${encodeURIComponent(wish)}`);
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      return reply.body.items.map((item: any) => item.id);
    };
    assert.deepEqual(await wished("Хочу погулять по зубропаркам"), [place("wish-name"), place("wish-text")]);
    assert.deepEqual(await wished("хочу поехать"), []);
  });

  await check("Alesya reads the journeys of the members in Minsk time", async () => {
    const tripId = await newTrip();
    await query(
      `INSERT INTO participant_travel_plans (id, trip_id, membership_id, user_id, origin_json, destination_json, return_json,
                                             outbound_at, return_at, mode, currency, color_key)
       VALUES ($1, $2, $3, $4, '{"label":"Брест"}', '{"label":"Минск"}', '{"label":"Брест"}',
               '2027-05-10T05:00:00Z', '2027-05-15T21:30:00Z', 'bus', 'BYN', 'blue')`,
      [randomUUID(), tripId, await membership(tripId, owner), owner]
    );
    const context = await fetchTripContext(tripId, { currentUserId: owner });
    assert.match(context ?? "", /отправление 2027-05-10 08:00/);
    assert.match(context ?? "", /возвращение 2027-05-16 00:30/);
  });

  await check("a deleted trip closes for everybody and leaves nothing behind", async () => {
    const tripId = await newTrip();
    const seen: string[] = [];
    const socket = {
      send: (data: string) => seen.push(JSON.parse(data).type),
      close: (code: number) => seen.push(`closed ${code}`),
    };
    hub.join({ ws: socket as never, userId: member, userName: "Member", tripId });
    await query(
      "INSERT INTO user_notifications (id, user_id, trip_id, type, title, message) VALUES ($1, $2, $3, 'trip-invite', 't', 'm')",
      [randomUUID(), member, tripId]
    );
    await query("INSERT INTO trip_personal_budgets (trip_id, user_id, total_limit) VALUES ($1, $2, 10)", [tripId, member]);
    seen.length = 0;
    assert.equal((await call(owner, "PATCH", `/trips/${tripId}`, { name: "New name" })).status, 200);
    assert.deepEqual(seen, ["trip_updated"]);
    assert.equal((await call(owner, "DELETE", `/trips/${tripId}`)).status, 204);
    assert.deepEqual(seen, ["trip_updated", "trip_deleted", "closed 4003"]);
    const rows = await query(
      "SELECT 1 FROM user_notifications WHERE trip_id = $1 UNION ALL SELECT 1 FROM trip_personal_budgets WHERE trip_id = $1",
      [tripId]
    );
    assert.equal(rows.length, 0);
  });

  await check("deleting an account frees the places of its trips", async () => {
    const tripId = await newTrip();
    await choose(tripId, ["minsk"]);
    assert.equal((await add(leaver, tripId, "museum")).status, 201);
    const deleted = await call(leaver, "DELETE", "/auth/me", {});
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.deepEqual((await chosen(tripId)).map((item) => item.id), [place("minsk")]);
    assert.deepEqual((await route(tripId)).stops.map((stop: any) => stop.name), ["minsk"]);
  });

  console.log(`${passed} passed`);
} finally {
  await pool.query("DELETE FROM trips WHERE id = ANY($1::text[])", [trips]);
  await pool.query("DELETE FROM users WHERE id = ANY($1::text[])", [users]);
  await pool.query("DELETE FROM location_catalog WHERE id LIKE $1", [`route-${tag}-%`]);
  server.close();
  server.closeAllConnections();
  await pool.end();
}
