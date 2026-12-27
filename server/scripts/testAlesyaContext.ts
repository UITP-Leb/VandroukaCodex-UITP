/**
 * What Alesya is told about a trip: the saved route, the budget of the person who asks, every goal
 * and the current city, which never delays the rest. Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env.JWT_SECRET ??= "alesya-context-test-secret-0123456789";
const token = (process.env.SERVICE_TOKEN ??= "alesya-context-test-token-0123456789");

/** Knows Hrodna and never answers about any other place. */
const addresses = http.createServer((req, res) => {
  if (!req.url?.includes("lat=53.68")) return;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ lat: "53.68", lon: "23.83", display_name: "Гродно", address: { city: "Гродно" } }));
});
await new Promise<void>((resolve) => addresses.listen(0, "127.0.0.1", resolve));
process.env.NOMINATIM_BASE = `http://127.0.0.1:${(addresses.address() as AddressInfo).port}`;
process.env.GEOCODER_MIN_INTERVAL_MS = "10";

const { createApp } = await import("../src/app.js");
const { signAccess } = await import("../src/auth/jwt.js");
const { pool, query } = await import("../src/db.js");
const { defaultTripCreationState } = await import("../src/trips/creationState.js");

const server = http.createServer(createApp(["http://localhost:3000"]));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

const [owner, member] = [randomUUID(), randomUUID()] as [string, string];
const trips: string[] = [];

async function call(user: string, method: string, path: string, body?: unknown): Promise<any> {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-service-token": token,
      authorization: `Bearer ${signAccess({ sub: user, email: `${user}@example.test` } as Parameters<typeof signAccess>[0])}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = await response.json().catch(() => null);
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(answer)}`);
  return answer;
}

const snapshot = (tripId: string, extra: object = {}, user = owner) =>
  call(user, "POST", "/rag/trip-context", { tripId, ...extra });
const line = (context: string, start: string) => context.split("\n").find((item) => item.startsWith(start));

async function newTrip(state: Parameters<typeof defaultTripCreationState>[0] = {}, totalBudget = 0): Promise<string> {
  const id = randomUUID();
  trips.push(id);
  await query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency, total_budget, start_date, end_date,
                        route_json, creation_state_json)
     VALUES ($1, $2, 'Test', '', 'group', 'active', 'BYN', $3, '2027-05-10', '2027-05-16',
             '{"destination":"Замки","points":[{"name":"Старое место"}]}', $4::jsonb)`,
    [id, owner, totalBudget, JSON.stringify(defaultTripCreationState({ onboardingCompleted: true, tripType: "friends", ...state }))]
  );
  for (const [user, role] of [[owner, "organizer"], [member, "member"]]) {
    await query("INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1, $2, $3, 'ready')", [id, user, role]);
  }
  return id;
}

async function addStops(tripId: string, count: number) {
  await query(
    `INSERT INTO route_stops (id, trip_id, day, time, name, description, lat, lng, position)
     SELECT $1 || '-' || n, $1, (n - 1) / 6 + 1, '10:00', 'Место ' || n, 'Описание', 53.9, 27.5, n FROM generate_series(1, $2::int) AS n`,
    [tripId, count]
  );
  await query(
    `INSERT INTO route_legs (id, trip_id, from_stop_id, to_stop_id, mode, duration, distance, position)
     SELECT $1 || '-leg-' || n, $1, $1 || '-' || n, $1 || '-' || (n + 1), 'drive', '-', '-', n FROM generate_series(1, $2::int - 1) AS n`,
    [tripId, count]
  );
}

/** The answers of a finished wizard. */
const planned = {
  routePlanning: { ...defaultTripCreationState().routePlanning, routeInitialized: true },
  selectedTripGoal: "castles",
  selectedTripGoals: ["castles", "nature", "gastro"],
  budgetAmount: 1500,
};

let passed = 0;
async function check(name: string, body: () => Promise<void>) {
  await body();
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  for (const id of [owner, member]) {
    await query(
      `INSERT INTO users (id, email, password_hash, name, is_verified, qa_paid_override)
       VALUES ($1, $2, 'not-a-login-hash', 'Traveler', true, true)`,
      [id, `${id}@example.test`]
    );
  }

  await check("the route comes from the saved stops only", async () => {
    const tripId = await newTrip(planned);
    await addStops(tripId, 2);
    const { context, routeStops } = await snapshot(tripId);
    assert.match(line(context, "Остановки")!, /День 1 10:00 — Место 1 \(Описание\).*Место 2/);
    assert.doesNotMatch(context, /Старое место/);
    assert.equal(routeStops.length, 2);

    await query("DELETE FROM route_stops WHERE trip_id = $1", [tripId]);
    const empty = await snapshot(tripId);
    assert.equal(line(empty.context, "Остановки"), "Остановки: маршрут пока пуст");
    assert.doesNotMatch(empty.context, /Старое место|Место 1/);
  });

  await check("every day of a long route is there", async () => {
    const tripId = await newTrip(planned);
    await addStops(tripId, 42);
    const { context } = await snapshot(tripId);
    const stops = line(context, "Остановки")!;
    assert.equal(stops.match(/День \d+ 10:00/g)!.length, 42);
    assert.match(stops, /День 7 10:00 — Место 42/);
    assert.doesNotMatch(context, /не показано: \d+\. Список/);
    assert.equal(line(context, "Переезды")!.match(/→ Место/g)!.length, 41);

    await query("DELETE FROM route_stops WHERE trip_id = $1", [tripId]);
    await addStops(tripId, 205);
    await query(
      `INSERT INTO calendar_events (id, trip_id, date, start_time, title, type, position)
       SELECT 'cal-stop-' || $1 || '-' || id, $1, '2027-05-10'::date + day, '10:00', name, 'activity', position
       FROM route_stops WHERE trip_id = $1`,
      [tripId]
    );
    const huge = (await snapshot(tripId)).context;
    const cut = line(huge, "Остановки")!;
    const missing = Number(cut.match(/ещё остановок не показано: (\d+)\. Список неполный/)![1]);
    assert.equal(cut.match(/День \d+ 10:00/g)!.length + missing, 205);
    for (const start of ["Расписание", "Переезды"]) assert.match(line(huge, start)!, /не показано: \d+\. Список неполный/);
    assert.ok(huge.length < 32_000, `${huge.length} characters leave room for the rest of the question`);
  });

  await check("a stop that no page shows is not a stop", async () => {
    const tripId = await newTrip(planned);
    await addStops(tripId, 3);
    await query("UPDATE route_stops SET stop_type = 'free-day', name = 'Свободный день' WHERE id = $1 || '-2'", [tripId]);
    await query("UPDATE route_stops SET requires_user_choice = true, name = 'Выберите кафе' WHERE id = $1 || '-3'", [tripId]);
    const { context, routeStops } = await snapshot(tripId);
    assert.deepEqual(routeStops.map((stop: { name: string }) => stop.name), ["Место 1"]);
    assert.doesNotMatch(line(context, "Остановки")!, /Свободный день|Выберите кафе/);
  });

  await check("the budget is the one on the budget page, in its currency", async () => {
    const tripId = await newTrip(planned, 1500);
    await call(owner, "PATCH", `/trips/${tripId}/budget`, { total_budget: 1500, categories: [{ id: "food", limit: 300 }] });
    await call(owner, "PATCH", `/trips/${tripId}/budget`, { total_budget: 900, currency: "EUR", categories: [{ id: "food", limit: 200 }] });
    const shared = await snapshot(tripId);
    assert.deepEqual(shared.budget, { amount: 900, currency: "EUR" });
    assert.equal(line(shared.context, "Плановый бюджет"), "Плановый бюджет: 900 EUR");
    assert.match(line(shared.context, "Бюджет по категориям")!, /Питание: 0\/200 EUR/);
    assert.doesNotMatch(shared.context, /1500|BYN/);

    await call(member, "PATCH", `/trips/${tripId}/budget/personal`, { total_budget: 250, categories: [{ id: "food", limit: 40 }] });
    const own = await snapshot(tripId, {}, member);
    assert.deepEqual(own.budget, { amount: 250, currency: "EUR" });
    assert.match(line(own.context, "Бюджет по категориям")!, /Питание: 0\/40 EUR/);
    assert.deepEqual((await snapshot(tripId)).budget, shared.budget, "the limit of one person is not the limit of another");
  });

  await check("a suggested amount is not a budget", async () => {
    for (const state of [{ ...planned, budgetMode: "no-limit", budgetAmount: 3500 }, {}]) {
      const { context, budget } = await snapshot(await newTrip(state));
      assert.equal(budget, null);
      assert.equal(line(context, "Плановый бюджет"), "Плановый бюджет: лимит не задан");
      assert.doesNotMatch(context, /3500|\d\/0 BYN/);
    }
    const spent = await newTrip();
    await call(owner, "POST", `/trips/${spent}/budget/expenses`, {
      title: "Обед", amount: 40, currency: "BYN", categoryId: "food", paidBy: owner, splitWith: [owner],
    });
    assert.equal(line((await snapshot(spent)).context, "Бюджет по категориям"), "Бюджет по категориям: Питание: 40 BYN, лимит не задан");
    const free = await snapshot(await newTrip({ ...planned, budgetAmount: 0 }));
    assert.deepEqual(free.budget, { amount: 0, currency: "BYN" }, "an entered zero is a budget");
  });

  await check("all chosen goals are named, defaults that nobody chose are not", async () => {
    const { context } = await snapshot(await newTrip({ ...planned, customTripGoal: "Без спешки" }));
    assert.equal(line(context, "Цель поездки"), "Цель поездки: castles, nature, gastro: Без спешки");
    const old = await snapshot(await newTrip({ ...planned, selectedTripGoals: undefined }));
    assert.equal(line(old.context, "Цель поездки"), "Цель поездки: castles");
    const withoutRoute = await snapshot(await newTrip({ selectedTripGoal: "castles", selectedTripGoals: ["castles"] }));
    assert.equal(line(withoutRoute.context, "Цель поездки"), "Цель поездки: castles");
    const quick = await snapshot(await newTrip());
    assert.doesNotMatch(quick.context, /Цель поездки|Minsk|Предпочитаемый транспорт/);
  });

  await check("a silent address provider does not hold the trip back", async () => {
    const tripId = await newTrip(planned);
    assert.equal((await snapshot(tripId, { currentLocation: { lat: 53.68, lng: 23.83 } })).currentCity, "Гродно");
    const startedAt = Date.now();
    const { context, currentCity } = await snapshot(tripId, { currentLocation: { lat: 52.1, lng: 23.7 } });
    assert.ok(Date.now() - startedAt < 4_000, `the trip was ready after ${Date.now() - startedAt} ms`);
    assert.equal(currentCity, null);
    assert.equal(context.split("\n")[1], "Текущий город пользователя: не определён");
    assert.match(context, /Цель поездки/);
  });

  await check("found materials come without a second copy of the trip when it is known already", async () => {
    const tripId = await newTrip(planned);
    const query = "Что посмотреть в замке";
    const alone = await call(owner, "POST", "/rag/context", { query, tripId, includeTripContext: false, allowLiveTransport: false });
    assert.equal(alone.tripContextUsed, false);
    assert.doesNotMatch(alone.context, /Контекст текущей поездки|Текущий город/);
    const together = await call(owner, "POST", "/rag/context", { query, tripId, allowLiveTransport: false });
    assert.equal(together.tripContextUsed, true);
  });

  console.log(`${passed} passed`);
} finally {
  await pool.query("DELETE FROM trips WHERE id = ANY($1::text[])", [trips]);
  await pool.query("DELETE FROM users WHERE id = ANY($1::text[])", [[owner, member]]);
  for (const listener of [server, addresses]) {
    listener.close();
    listener.closeAllConnections();
  }
  await pool.end();
}
