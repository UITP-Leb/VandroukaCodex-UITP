/**
 * What a person fills in or leaves behind in a trip: preferences, public links, notification
 * marks, and the values that settings, tasks, the route and the wizard accept.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env.JWT_SECRET ??= "trip-members-test-secret-0123456789ab";
process.env.SERVICE_TOKEN ??= "trip-members-test-token-0123456789ab";

const { createApp } = await import("../src/app.js");
const { signAccess } = await import("../src/auth/jwt.js");
const { pool, query, queryOne } = await import("../src/db.js");
const { hub } = await import("../src/ws/hub.js");

const server = http.createServer(createApp(["http://localhost:3000"]));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

const tripId = randomUUID();
const users = Array.from({ length: 7 }, () => randomUUID());
const [owner, anna, boris, vera, guest, curator, outsider] = users as [string, string, string, string, string, string, string];

type Reply = { status: number; body: any };
async function request(user: string | null, method: string, path: string, body?: unknown): Promise<Reply> {
  const response = await fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(user && {
        authorization: `Bearer ${signAccess({ sub: user, email: `${user}@example.test` } as Parameters<typeof signAccess>[0])}`,
      }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}
const call = (user: string, method: string, path: string, body?: unknown) =>
  request(user, method, `/trips/${tripId}${path}`, body);

const join = (user: string) =>
  query("INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1, $2, 'member', 'ready')", [tripId, user]);
const trip = async () => (await call(owner, "GET", "")).body;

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
      [id, `${id}@example.test`, `Person ${index}`]
    );
  }
  await query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency, start_date, end_date)
     VALUES ($1, $2, 'members', '', 'group', 'active', 'BYN', '2027-05-10', '2027-05-14')`,
    [tripId, owner]
  );
  await query("INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1, $2, 'organizer', 'ready')", [tripId, owner]);
  for (const id of [anna, boris, vera, guest]) await join(id);
  await query(
    `INSERT INTO trip_curator_assignments (id, trip_id, user_id, status, starts_at, assigned_by)
     VALUES ($1, $2, $3, 'active', now() - interval '1 hour', 'qa')`,
    [randomUUID(), tripId, curator]
  );

  await check("preferences are saved by the member or the organizer and seen by the group", async () => {
    const filled = { dietaryRestrictions: "no nuts", activityLevel: "low", bringing: "a tent", notes: "" };
    const save = (user: string, member: string, body: unknown = filled) =>
      call(user, "PATCH", `/members/${member}/preferences`, body);
    const preferencesOf = async (member: string) =>
      (await call(vera, "GET", "")).body.members.find((item: { id: string }) => item.id === member).preferences;

    const saved = await save(anna, anna);
    assert.deepEqual([saved.status, saved.body.preferences], [200, filled]);
    assert.deepEqual(await preferencesOf(anna), filled);
    assert.equal((await save(owner, anna, { ...filled, bringing: "" })).status, 200);
    assert.equal((await preferencesOf(anna)).bringing, "");

    for (const [user, expected] of [[boris, 403], [curator, 403], [outsider, 404]] as const) {
      assert.equal((await save(user, anna)).status, expected);
    }
    assert.equal((await save(owner, outsider)).status, 404);
    for (const wrong of [{ ...filled, activityLevel: "huge" }, { ...filled, notes: "x".repeat(2001) }, {}]) {
      assert.equal((await save(anna, anna, wrong)).status, 400);
    }
    await query("UPDATE trips SET group_status = 'closed' WHERE id = $1", [tripId]);
    assert.equal((await save(anna, anna)).status, 409);
    await query("UPDATE trips SET group_status = 'active' WHERE id = $1", [tripId]);
    assert.equal((await preferencesOf(anna)).bringing, "");
  });

  await check("a public link ends with the membership of its author or with the group", async () => {
    const share = async (user: string) => {
      const created = await call(user, "POST", "/share-link", {});
      assert.equal(created.status, 201);
      return new URL(created.body.url).pathname.split("/").pop()!;
    };
    const opens = async (token: string) => (await request(null, "GET", `/trips/shared/${token}`)).status;
    const [organizers, left, removed, deleted] = [await share(owner), await share(boris), await share(vera), await share(guest)];
    for (const token of [organizers, left, removed, deleted]) assert.equal(await opens(token), 200);

    assert.equal((await call(boris, "POST", "/leave")).status, 204);
    assert.equal((await call(owner, "DELETE", `/members/${vera}`)).status, 204);
    assert.deepEqual([await opens(organizers), await opens(left), await opens(removed), await opens(deleted)], [200, 404, 404, 200]);
    assert.equal((await request(guest, "DELETE", "/auth/me", {})).status, 200);
    assert.deepEqual([await opens(organizers), await opens(deleted)], [200, 404]);
    // Whoever comes back makes a new link; the old one stays closed.
    await join(boris);
    const again = await share(boris);
    assert.deepEqual([await opens(left), await opens(again)], [404, 200]);
    await join(vera);

    // Somebody who left when links were not revoked yet.
    await query("DELETE FROM trip_members WHERE trip_id = $1 AND user_id = $2", [tripId, boris]);
    assert.deepEqual([await opens(again), await opens(organizers)], [404, 200]);
    await join(boris);

    // Closing the group ends all of them, and opening it again does not bring them back.
    assert.equal((await call(owner, "POST", "/group/status", { status: "closed" })).status, 200);
    assert.deepEqual([await opens(again), await opens(organizers)], [404, 404]);
    assert.equal((await call(owner, "POST", "/group/status", { status: "active" })).status, 200);
    assert.deepEqual([await opens(organizers), await opens(await share(owner))], [404, 200]);
  });

  await check("a public link shows the same stops as the route of the trip", async () => {
    const stops = [["sight", "attraction", false], ["pause", "free-day", false], ["bed", "accommodation", true], ["lake", "attraction", false]] as const;
    for (const [position, [id, type, isPlaceholder]] of stops.entries()) {
      await query(
        `INSERT INTO route_stops (id, trip_id, day, time, name, description, lat, lng, stop_type, requires_user_choice, position)
         VALUES ($1, $2, 1, '10:00', $3, '', 53.9, 27.5, $4, $5, $6)`,
        [`${tripId}-${id}`, tripId, id, type, isPlaceholder, position]
      );
    }
    for (const [from, to, position] of [["sight", "pause", 0], ["sight", "lake", 1]] as const) {
      await query(
        `INSERT INTO route_legs (id, trip_id, from_stop_id, to_stop_id, mode, duration, distance, position)
         VALUES ($1, $2, $3, $4, 'drive', '1 h', '50 km', $5)`,
        [randomUUID(), tripId, `${tripId}-${from}`, `${tripId}-${to}`, position]
      );
    }
    const { url } = (await call(owner, "POST", "/share-link", {})).body;
    const shared = (await request(null, "GET", `/trips/shared/${new URL(url).pathname.split("/").pop()}`)).body.route;
    const own = (await call(owner, "GET", "/route")).body;
    assert.deepEqual(shared.stops.map((stop: { name: string }) => stop.name), ["sight", "lake"]);
    assert.deepEqual(shared.stops.map((stop: { id: string }) => stop.id), own.stops.map((stop: { id: string }) => stop.id));
    assert.deepEqual(shared.legs.map((leg: { toStopId: string }) => leg.toStopId), [`${tripId}-lake`]);
    await query("DELETE FROM route_legs WHERE trip_id = $1", [tripId]);
    await query("DELETE FROM route_stops WHERE trip_id = $1", [tripId]);
  });

  await check("open pages learn that a member or the organizer has deleted the account", async () => {
    const [organizer, member, friend, sharedTrip] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const people = [organizer, member, friend];
    for (const id of people) {
      await query("INSERT INTO users (id, email, password_hash, name, is_verified) VALUES ($1, $2, 'not-a-login-hash', 'Person', true)", [
        id, `${id}@example.test`,
      ]);
    }
    try {
      await query(
        `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency)
         VALUES ($1, $2, 'shared', '', 'group', 'active', 'BYN')`,
        [sharedTrip, organizer]
      );
      for (const [index, id] of people.entries()) {
        await query(
          `INSERT INTO trip_members (trip_id, user_id, role, status, joined_at)
           VALUES ($1, $2, $3, 'ready', now() + $4 * interval '1 second')`,
          [sharedTrip, id, index === 0 ? "organizer" : "member", index]
        );
      }
      const open = (userId: string) => {
        const page = { events: [] as Array<{ type: string; userId?: string }>, closed: false };
        const ws = { send: (data: string) => page.events.push(JSON.parse(data)), close: () => { page.closed = true; } };
        hub.join({ ws: ws as never, userId, userName: "Person", tripId: sharedTrip, canReadChat: false });
        return page;
      };
      const [organizersPage, membersPage, friendsPage] = people.map(open);
      const hasLeft = (page: typeof friendsPage, userId: string) =>
        page!.events.some((event) => event.type === "member_left" && event.userId === userId);

      assert.equal((await request(member, "DELETE", "/auth/me", {})).status, 200);
      assert.deepEqual([hasLeft(organizersPage, member), hasLeft(friendsPage, member)], [true, true]);
      assert.deepEqual([membersPage!.closed, organizersPage!.closed, friendsPage!.closed], [true, false, false]);

      assert.equal((await request(organizer, "DELETE", "/auth/me", {})).status, 200);
      assert.equal(hasLeft(friendsPage, organizer), true);
      assert.equal((await request(friend, "GET", `/trips/${sharedTrip}`)).body.owner_id, friend);
    } finally {
      await query("DELETE FROM trips WHERE id = $1", [sharedTrip]);
      await query("DELETE FROM users WHERE id = ANY($1::text[])", [people]);
    }
  });

  await check("leaving works while the others read and change the trip", async () => {
    for (let round = 0; round < 12; round += 1) {
      const replies = await Promise.all([
        call(anna, "POST", "/leave"),
        call(boris, "GET", "/budget"),
        call(owner, "DELETE", `/members/${vera}`),
        call(owner, "GET", "/workspace"),
        call(owner, "PUT", "/locations/selections", { location_ids: [] }),
        call(boris, "POST", "/messages", { text: `round ${round}` }),
      ]);
      assert.deepEqual(replies.map(({ status }) => status), [204, 200, 204, 200, 200, 200], JSON.stringify(replies));
      await join(anna);
      await join(vera);
    }
  });

  await check("the traveller count is the number of members", async () => {
    // A former member still takes part in an old expense, and so in the balances.
    await query(
      `INSERT INTO budget_expenses (id, trip_id, category_id, title, amount, currency, paid_by, split_with, source, created_at)
       VALUES ($1, $2, 'food', 'Dinner', 30, 'BYN', $3, $4::text[], 'manual', now())`,
      [randomUUID(), tripId, owner, [owner, outsider]]
    );
    const budget = await call(curator, "GET", "/budget");
    assert.deepEqual([budget.status, budget.body.traveler_count], [200, 4]);
  });

  await check("settings, tasks, the route and the wizard refuse values without a meaning", async () => {
    const before = await trip();
    const refused = async (method: string, path: string, body: unknown, code?: string) => {
      const reply = await call(owner, method, path, body);
      assert.equal(reply.status, 400, `${method} ${path} ${JSON.stringify(body)}: ${JSON.stringify(reply.body)}`);
      if (code) assert.equal(reply.body.code, code);
    };
    await refused("PATCH", "", { name: "   " });
    await refused("PATCH", "", { totalBudget: -1 });
    await refused("PATCH", "", { totalBudget: 1_000_001 }, "BUDGET_CAP_EXCEEDED");
    await refused("PATCH", "", { currency: "XYZ" });
    await refused("PATCH", "", { startDate: "2027-01-01", endDate: "2029-01-01" }, "TRIP_TOO_LONG");
    const after = await trip();
    for (const field of ["name", "total_budget", "currency", "start_date", "end_date"]) assert.equal(after[field], before[field]);
    // The limit is the same sum in every currency.
    assert.equal((await call(owner, "PATCH", "", { name: "  Lakes  ", totalBudget: 5_000_000, currency: "RUB" })).status, 200);
    assert.equal((await trip()).name, "Lakes");
    assert.equal((await call(owner, "PATCH", "", { totalBudget: 0, currency: "BYN" })).status, 200);
    assert.equal((await request(owner, "POST", "/trips", { name: "  " })).status, 400);

    await refused("POST", "/tasks", { title: "  " });
    const task = await call(owner, "POST", "/tasks", { title: " Tickets " });
    assert.equal(task.body.title, "Tickets");
    await refused("PATCH", `/tasks/${task.body.id}`, { title: "" });

    const stop = { id: randomUUID(), type: "custom", day: 1, time: "10:00", name: "Lake", coordinates: [53.9, 27.5] };
    await refused("PUT", "/route", { stops: [{ ...stop, time: "25:99" }], legs: [] });
    await refused("PUT", "/route", { stops: [{ ...stop, estimatedDurationMinutes: -100 }], legs: [] });
    for (const time of ["", "23:59", "after lunch"]) {
      assert.equal((await call(owner, "PUT", "/route", { stops: [{ ...stop, time }], legs: [] })).status, 200);
    }
    // Without the list nothing is said about the places, so none of them is removed.
    await refused("PUT", "/locations/selections", {});

    const state = (await call(owner, "GET", "/creation")).body;
    const dates = { departureDate: "2027-05-14", returnDate: "2027-05-10" };
    for (const wrong of [{ budgetAmount: -5 }, { budgetAmount: 1e300 }, { travelDates: dates }]) {
      await refused("PATCH", "/creation", wrong, "TRIP_ANSWERS_INVALID");
    }
    await refused("PUT", "/creation", { ...state, travelDates: { ...state.travelDates, ...dates } }, "TRIP_ANSWERS_INVALID");
    const tooLong = { departureDate: "2027-05-10", returnDate: "2029-05-10" };
    await refused("PATCH", "/creation", { travelDates: tooLong }, "TRIP_TOO_LONG");
    // A trip that has its dates from the wizard only is checked as well, a trip saved earlier stays editable.
    const longDates = { startDate: tooLong.departureDate, endDate: tooLong.returnDate };
    await query(
      `UPDATE trips SET start_date = NULL, end_date = NULL,
         creation_state_json = jsonb_set(creation_state_json, '{travelDates}', $2::jsonb) WHERE id = $1`,
      [tripId, JSON.stringify({ ...tooLong, flexibleDates: false })]
    );
    await refused("PATCH", "", longDates, "TRIP_TOO_LONG");
    await query("UPDATE trips SET start_date = $2, end_date = $3 WHERE id = $1", [tripId, longDates.startDate, longDates.endDate]);
    assert.equal((await call(owner, "PATCH", "", { ...longDates, name: "Lakes" })).status, 200);
    for (const possible of [{ travelDates: { departureDate: "2027-05-10", returnDate: null } }, { budgetAmount: 5_000_000, budgetCurrency: "RUB" }]) {
      assert.equal((await call(owner, "PATCH", "/creation", possible)).status, 200);
    }
    // An odd value saved earlier does not get in the way of other answers.
    await query("UPDATE trips SET creation_state_json = jsonb_set(creation_state_json, '{budgetAmount}', '-7') WHERE id = $1", [tripId]);
    assert.equal((await call(owner, "PATCH", "/creation", { customTripGoal: "lakes" })).body.budgetAmount, -7);
  });

  await check("notification marks of several devices are added up", async () => {
    const save = (body: unknown) => request(anna, "PUT", "/notifications/state", body);
    const saved = async () => (await request(anna, "GET", "/notifications/state")).body;
    await query("UPDATE users SET notifications_json = '{\"email\": false}'::jsonb WHERE id = $1", [anna]);
    await save({ readIds: ["n1", "n2"], deletedIds: ["n3"] });
    // A phone that has not seen the marks of the laptop.
    assert.equal((await save({ readIds: ["n9"] })).status, 200);
    assert.deepEqual(await saved(), { readIds: ["n1", "n2", "n9"], deletedIds: ["n3"] });
    await Promise.all(Array.from({ length: 10 }, (_, index) => save({ deletedIds: [`d${index}`] })));
    assert.equal((await saved()).deletedIds.length, 11);
    // The oldest marks make room for new ones, a repeated one counts as new.
    await save({ readIds: ["n1", ...Array.from({ length: 499 }, (_, index) => `m${index}`)] });
    const { readIds } = await saved();
    assert.equal(readIds.length, 500);
    assert.deepEqual([readIds.includes("n1"), readIds.includes("n2")], [true, false]);
    const other = await queryOne<{ email: boolean }>("SELECT (notifications_json ->> 'email')::boolean AS email FROM users WHERE id = $1", [anna]);
    assert.equal(other!.email, false);
  });

  await check("a friend without a picture has no picture address", async () => {
    await query("UPDATE users SET avatar = $2 WHERE id = $1", [vera, "https://example.test/vera.jpg"]);
    for (const friend of [boris, vera]) {
      await query("INSERT INTO friendships (user_id, friend_id) VALUES ($1, $2)", [anna, friend]);
    }
    const friends = (await request(anna, "GET", "/friends")).body as Array<{ id: string; avatar: string | null }>;
    assert.equal(friends.find(({ id }) => id === boris)!.avatar, null);
    assert.equal(friends.find(({ id }) => id === vera)!.avatar, "https://example.test/vera.jpg");
    const link = await request(anna, "POST", "/friends/invites", {});
    assert.deepEqual([link.status, link.body.inviterAvatar], [201, null]);
    assert.equal((await request(outsider, "GET", `/friends/invites/${link.body.token}`)).body.inviterAvatar, null);
  });

  console.log(`${passed} passed`);
} finally {
  await pool.query("DELETE FROM trips WHERE id = $1 OR owner_id = ANY($2)", [tripId, users]);
  await pool.query("DELETE FROM users WHERE id = ANY($1::text[])", [users]);
  server.close();
  server.closeAllConnections();
  await pool.end();
}
