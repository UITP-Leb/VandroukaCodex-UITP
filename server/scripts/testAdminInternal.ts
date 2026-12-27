/**
 * What the admin panel changes through the internal API: a trip under the rules
 * of the application, and the messages that open pages receive.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env.JWT_SECRET ??= "admin-internal-test-secret-0123456789";
process.env.SERVICE_TOKEN ??= "admin-internal-test-token-0123456789";

const { createApp } = await import("../src/app.js");
const { signAccess } = await import("../src/auth/jwt.js");
const { pool, query, queryOne } = await import("../src/db.js");
const { convertCurrency } = await import("../src/lib/currency.js");
const { hub } = await import("../src/ws/hub.js");

const server = http.createServer(createApp(["http://localhost:3000"]));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

const tripId = randomUUID();
const [owner, member] = [randomUUID(), randomUUID()];
const admin = { id: "7", email: "support@example.test", role: "admin" };

async function send(method: string, path: string, body: unknown, headers: Record<string, string>) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => null)) as any };
}
const internal = (method: string, path: string, body?: unknown) =>
  send(method, `/internal/trips/${tripId}${path}`, body, { "x-service-token": process.env.SERVICE_TOKEN! });
const edit = (changes: Record<string, unknown>) => internal("PATCH", "", { admin, changes });
const asOwner = (method: string, path: string, body?: unknown) =>
  send(method, `/trips/${tripId}${path}`, body, {
    authorization: `Bearer ${signAccess({ sub: owner, email: `${owner}@example.test` } as Parameters<typeof signAccess>[0])}`,
  });

const events: string[] = [];
const received = () => events.splice(0);
hub.join({
  tripId, userId: owner, userName: "Owner", canReadChat: true,
  ws: { send: (data: string) => events.push((JSON.parse(data) as { type: string }).type) } as never,
});

const stored = () => queryOne<Record<string, any>>(
  `SELECT name, start_date::text, end_date::text, total_budget::float AS total, currency, workspace_mode,
          creation_state_json->'travelDates'->>'departureDate' AS wizard_start,
          creation_state_json->'travelDates'->>'returnDate' AS wizard_end
   FROM trips WHERE id = $1`, [tripId]);
const auditCount = async () =>
  Number((await queryOne<{ n: string }>("SELECT count(*) AS n FROM admin_audit_log WHERE resource_id = $1", [tripId]))!.n);

let passed = 0;
async function check(name: string, body: () => Promise<void>) {
  await body();
  received();
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  for (const id of [owner, member]) {
    await query(
      `INSERT INTO users (id, email, password_hash, name, is_verified, qa_paid_override)
       VALUES ($1, $2, 'not-a-login-hash', 'Person', true, true)`,
      [id, `${id}@example.test`],
    );
  }
  await query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency, total_budget, start_date, end_date, creation_state_json)
     VALUES ($1, $2, 'Weekend', '', 'group', 'active', 'BYN', 1000, '2027-05-10', '2027-05-14',
             '{"onboardingCompleted": true, "travelDates": {"departureDate": "2027-05-10", "returnDate": "2027-05-14"}}')`,
    [tripId, owner],
  );
  await query(
    `INSERT INTO trip_members (trip_id, user_id, role, status)
     VALUES ($1, $2, 'organizer', 'ready'), ($1, $3, 'member', 'ready')`,
    [tripId, owner, member],
  );
  const saved = await asOwner("PUT", "/route", {
    stops: [
      { id: `a-${tripId}`, type: "custom", name: "Castle", day: 1, time: "10:00", coordinates: [53.45, 26.47] },
      { id: `b-${tripId}`, type: "custom", name: "Palace", day: 3, time: "11:00", coordinates: [53.22, 26.69] },
    ],
    legs: [],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  received();

  await check("a service token is required", async () => {
    const reply = await send("PATCH", `/internal/trips/${tripId}`, { admin, changes: { name: "Other" } }, {});
    assert.equal(reply.status, 401);
    assert.equal((await stored())!.name, "Weekend");
  });

  await check("a change that the application refuses is refused here too and leaves no trace", async () => {
    const before = await stored();
    for (const [changes, status, code] of [
      [{ startDate: "2027-06-01", endDate: "2027-06-02" }, 409, "TRIP_DATES_ROUTE_CONFLICT"],
      [{ endDate: "2027-05-01" }, 400, "TRIP_DATE_INVALID"],
      [{ startDate: null }, 400, "TRIP_DATE_INVALID"],
      [{ workspaceMode: "solo" }, 409, "WORKSPACE_MODE_GROUP_REQUIRED"],
      [{ name: "Renamed", totalBudget: 1_000_001 }, 400, "BUDGET_CAP_EXCEEDED"],
    ] as const) {
      const reply = await edit(changes);
      assert.deepEqual([reply.status, reply.body.code], [status, code], JSON.stringify(changes));
    }
    assert.deepEqual(await stored(), before);
    assert.equal(await auditCount(), 0);
    assert.deepEqual(received(), []);
  });

  await check("new dates move the calendar and the copy of the wizard, and open pages learn about it", async () => {
    const reply = await edit({ startDate: "2027-06-01", endDate: "2027-06-04" });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.deepEqual([reply.body.row.start_date, reply.body.row.end_date], ["2027-06-01", "2027-06-04"]);
    const trip = (await stored())!;
    assert.deepEqual([trip.start_date, trip.wizard_start, trip.end_date, trip.wizard_end],
      ["2027-06-01", "2027-06-01", "2027-06-04", "2027-06-04"]);
    const days = await query<{ date: string }>(
      "SELECT DISTINCT date::text AS date FROM calendar_events WHERE trip_id = $1 ORDER BY 1", [tripId]);
    assert.deepEqual(days.map((row) => row.date), ["2027-06-01", "2027-06-03"]);
    assert.deepEqual(received(), ["calendar_updated", "trip_updated"]);
  });

  await check("a scheduled event outside the new dates stops the change", async () => {
    await query(
      `INSERT INTO calendar_events (id, trip_id, date, type, title, position) VALUES ($1, $2, '2027-06-04', 'activity', 'Concert', 9)`,
      [`manual-${tripId}`, tripId],
    );
    const reply = await edit({ endDate: "2027-06-03" });
    assert.deepEqual([reply.status, reply.body.code], [409, "TRIP_DATES_CALENDAR_CONFLICT"]);
  });

  await check("another currency converts the plan, the expenses and the personal limits", async () => {
    assert.equal((await asOwner("POST", "/budget/expenses", { title: "Dinner", amount: 100, category_id: "food" })).status, 201);
    assert.equal((await asOwner("PATCH", "/budget/personal", { total_budget: 400, categories: [] })).status, 200);
    received();
    const reply = await edit({ currency: "USD" });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const expense = (await queryOne<Record<string, any>>(
      "SELECT amount::float AS amount, currency, updated_by FROM budget_expenses WHERE trip_id = $1", [tripId]))!;
    assert.deepEqual(expense, { amount: convertCurrency(100, "BYN", "USD"), currency: "USD", updated_by: null });
    assert.equal((await stored())!.total, convertCurrency(1000, "BYN", "USD"));
    const personal = (await queryOne<{ total: number }>(
      "SELECT total_limit::float AS total FROM trip_personal_budgets WHERE trip_id = $1 AND user_id = $2", [tripId, owner]))!;
    assert.equal(personal.total, convertCurrency(400, "BYN", "USD"));
    const spent = (await queryOne<{ spent: number }>(
      "SELECT spent_amount::float AS spent FROM budget_categories WHERE trip_id = $1 AND id = 'food'", [tripId]))!;
    assert.equal(spent.spent, expense.amount);
    assert.deepEqual(received(), ["budget_updated", "trip_updated"]);
  });

  await check("a new total is the plan that the organizer sees", async () => {
    assert.equal((await edit({ totalBudget: 750, name: "Long weekend" })).status, 200);
    const trip = (await stored())!;
    assert.deepEqual([trip.total, trip.name, trip.currency], [750, "Long weekend", "USD"]);
    assert.equal((await asOwner("GET", "/budget")).body.total_budget, 750);
    assert.ok(received().includes("budget_updated"));
  });

  await check("every change is in the audit log with the values before and after", async () => {
    const rows = await query<Record<string, any>>(
      `SELECT admin_id, admin_email, admin_role, action, resource, before_json, after_json
       FROM admin_audit_log WHERE resource_id = $1 ORDER BY id`, [tripId]);
    assert.equal(rows.length, 3);
    const last = rows[2]!;
    assert.deepEqual([last.admin_id, last.admin_email, last.admin_role, last.action, last.resource],
      [admin.id, admin.email, admin.role, "trip.update", "trips"]);
    assert.deepEqual([last.before_json.name, last.after_json.name], ["Weekend", "Long weekend"]);
    assert.equal(Number(last.after_json.total_budget), 750);
  });

  await check("a trip with one person becomes personal", async () => {
    await query("DELETE FROM trip_members WHERE trip_id = $1 AND user_id = $2", [tripId, member]);
    assert.equal((await edit({ workspaceMode: "solo" })).status, 200);
    assert.equal((await stored())!.workspace_mode, "solo");
  });

  await check("a moderated message leaves the open chat and comes back", async () => {
    const id = randomUUID();
    await query(
      `INSERT INTO messages (id, trip_id, user_id, user_name, text, type, is_deleted) VALUES ($1, $2, $3, 'Person', 'hello', 'user', true)`,
      [id, tripId, owner],
    );
    assert.equal((await internal("POST", `/messages/${id}/moderated`)).status, 200);
    assert.deepEqual(received(), ["message_deleted"]);
    await query("UPDATE messages SET is_deleted = false WHERE id = $1", [id]);
    assert.equal((await internal("POST", `/messages/${id}/moderated`)).status, 200);
    assert.deepEqual(received(), ["message_restored"]);
    assert.equal((await internal("POST", `/messages/${randomUUID()}/moderated`)).status, 404);
    assert.deepEqual(received(), []);
  });

  console.log(`admin internal tests: ${passed} passed`);
} finally {
  await query("DELETE FROM admin_audit_log WHERE resource_id = $1", [tripId]);
  await query("DELETE FROM trips WHERE id = $1", [tripId]);
  await query("DELETE FROM users WHERE id = ANY($1::text[])", [[owner, member]]);
  server.close();
  server.closeAllConnections();
  await pool.end();
}
