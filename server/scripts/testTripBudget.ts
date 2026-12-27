/**
 * The budget of a trip: one answer per person on every endpoint, totals in one
 * currency, a currency switch that converts everything and can be undone.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env.JWT_SECRET ??= "trip-budget-test-secret-0123456789abcdef";
process.env.SERVICE_TOKEN ??= "trip-budget-test-token-0123456789abcdef";

const { createApp } = await import("../src/app.js");
const { signAccess } = await import("../src/auth/jwt.js");
const { convertCurrency } = await import("../src/lib/currency.js");
const { pool, query, queryOne } = await import("../src/db.js");

const server = http.createServer(createApp(["http://localhost:3000"]));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trips`;

const [owner, member, curator] = [randomUUID(), randomUUID(), randomUUID()];
const trips: string[] = [];

type Reply = { status: number; body: any };
async function call(user: string, method: string, path: string, body?: unknown): Promise<Reply> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${signAccess({ sub: user, email: `${user}@example.test` } as Parameters<typeof signAccess>[0])}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function ok(user: string, method: string, path: string, body?: unknown) {
  const reply = await call(user, method, path, body);
  assert.ok(reply.status < 300, `${method} ${path}: ${reply.status} ${JSON.stringify(reply.body)}`);
  return reply.body;
}

async function newTrip(totalBudget = 0): Promise<string> {
  const tripId = randomUUID();
  trips.push(tripId);
  await query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency, total_budget, start_date, end_date)
     VALUES ($1, $2, 'budget', '', 'group', 'active', 'BYN', $3, '2027-05-10', '2027-05-14')`,
    [tripId, owner, totalBudget]
  );
  for (const [user, role] of [[owner, "organizer"], [member, "member"]]) {
    await query("INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1, $2, $3, 'ready')", [tripId, user, role]);
  }
  await query("INSERT INTO trip_curator_assignments (id, trip_id, user_id, assigned_by) VALUES ($1, $2, $3, 'test')", [
    randomUUID(),
    tripId,
    curator,
  ]);
  return tripId;
}

async function setOwnTransport(tripId: string, cost: number) {
  await query(
    `INSERT INTO participant_travel_plans (id, trip_id, membership_id, user_id, origin_json, destination_json, return_json,
                                           outbound_at, return_at, mode, estimated_cost, currency, color_key)
     SELECT $1, trip_id, membership_id, user_id, '{}', '{}', '{}',
            '2027-05-10T08:00:00Z', '2027-05-14T08:00:00Z', 'bus', $4, 'BYN', 'blue'
     FROM trip_members WHERE trip_id = $2 AND user_id = $3`,
    [randomUUID(), tripId, member, cost]
  );
}

const budgetOf = (user: string, tripId: string) => ok(user, "GET", `/${tripId}/budget`);
const titles = (budget: any): string[] => budget.expenses.map((expense: any) => expense.title).sort();
const limitOf = (budget: any, id: string): number => budget.categories.find((category: any) => category.id === id)?.limit;
const spentOf = (budget: any, id: string): number => budget.categories.find((category: any) => category.id === id)?.spent;

/** Every stored amount of a trip budget, to compare before and after. */
async function amounts(tripId: string) {
  const [trip, categories, personal, expenses, shares] = await Promise.all([
    query("SELECT total_budget, currency, creation_state_json->'budgetAmount' AS planned, creation_state_json->'budgetCurrency' AS planned_currency FROM trips WHERE id = $1", [tripId]),
    query("SELECT id, limit_amount FROM budget_categories WHERE trip_id = $1 ORDER BY id", [tripId]),
    query("SELECT user_id, total_limit, category_limits_json FROM trip_personal_budgets WHERE trip_id = $1 ORDER BY user_id", [tripId]),
    query("SELECT id, amount, currency FROM budget_expenses WHERE trip_id = $1 ORDER BY id", [tripId]),
    query("SELECT expense_id, participant_user_id, amount FROM budget_expense_allocations WHERE trip_id = $1 ORDER BY 1, 2", [tripId]),
  ]);
  return { trip, categories, personal, expenses, shares };
}

let passed = 0;
async function check(name: string, body: () => Promise<void>) {
  await body();
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  for (const id of [owner, member, curator]) {
    await query(
      `INSERT INTO users (id, email, password_hash, name, is_verified, qa_paid_override)
       VALUES ($1, $2, 'not-a-login-hash', 'Traveler', true, true)`,
      [id, `${id}@example.test`]
    );
  }

  await check("both budget endpoints give a person the same answer", async () => {
    const trip = await newTrip(3000);
    await ok(owner, "PATCH", `/${trip}/budget`, { categories: [{ id: "food", limit: 500 }] });
    await ok(owner, "POST", `/${trip}/budget/expenses`, { title: "Owner lunch", categoryId: "food", amount: 40 });
    await ok(member, "POST", `/${trip}/budget/expenses`, { title: "Member lunch", categoryId: "food", amount: 25 });
    await ok(member, "PATCH", `/${trip}/budget/personal`, { total_budget: 700, categories: [{ id: "food", limit: 90 }] });

    for (const user of [owner, member, curator]) {
      const direct = await budgetOf(user, trip);
      const workspace = await ok(user, "GET", `/${trip}/workspace?sections=budget`);
      assert.deepEqual(workspace.budget, direct);
    }

    const forMember = await budgetOf(member, trip);
    assert.deepEqual(titles(forMember), ["Member lunch"]);
    assert.equal(forMember.total_budget, 700);
    assert.equal(forMember.total_spent, 25);
    assert.equal(limitOf(forMember, "food"), 90);
    assert.equal(spentOf(forMember, "food"), 25);
    assert.deepEqual(forMember.balances, []);
    assert.deepEqual(forMember.participant_totals, []);

    // Without a personal limit the plan of the trip applies.
    const forOwner = await budgetOf(owner, trip);
    assert.deepEqual(titles(forOwner), ["Owner lunch"]);
    assert.equal(forOwner.total_budget, 3000);
    assert.equal(limitOf(forOwner, "food"), 500);

    const forCurator = await budgetOf(curator, trip);
    assert.equal(forCurator.read_only, true);
    assert.equal(forCurator.total_spent, 65);
    assert.equal(forCurator.expenses, undefined);
  });

  await check("a limit of zero is kept and does not fall back to the plan", async () => {
    const trip = await newTrip(3000);
    await ok(member, "PATCH", `/${trip}/budget/personal`, { total_budget: 0, categories: [] });
    assert.equal((await budgetOf(member, trip)).total_budget, 0);
  });

  await check("own entry fees and own transport are part of the personal budget", async () => {
    const trip = await newTrip();
    const placeId = `budget-${trip}`;
    await query(
      `INSERT INTO location_catalog (id, name_key, name, name_ru, description_key, description, category, rating, price, duration,
                                     image, lat, lng, entry_fee, entry_fee_source_reference, content_status, is_active)
       VALUES ($1, 'k', 'Castle', 'Castle', 'k', 'd', 'culture', 0, '', '', '', 53.9, 27.5, 34, 'ticket office', 'published', true)`,
      [placeId]
    );
    try {
      await query(
        `INSERT INTO trip_location_selections (selection_id, trip_id, catalog_location_id, added_by, position, lat, lng, name)
         VALUES ($1, $2, $3, $4, 0, 53.9, 27.5, 'Castle')`,
        [randomUUID(), trip, placeId, owner]
      );
      await setOwnTransport(trip, 60);
      const forMember = await budgetOf(member, trip);
      assert.equal(forMember.expenses.length, 2, JSON.stringify(forMember.expenses));
      assert.equal(forMember.total_spent, 94);
      assert.equal(spentOf(forMember, "activities"), 34);
      assert.equal(spentOf(forMember, "transport"), 60);
      assert.ok(forMember.expenses.every((expense: any) =>
        expense.paid_by === member && expense.allocations.length === 1 && expense.allocations[0].userId === member));
      const forOwner = await budgetOf(owner, trip);
      assert.deepEqual([forOwner.expenses.length, forOwner.total_spent], [1, 34]);
      assert.equal((await budgetOf(curator, trip)).total_spent, 128);
    } finally {
      await query("DELETE FROM trip_location_selections WHERE catalog_location_id = $1", [placeId]);
      await query("DELETE FROM budget_expenses WHERE source_id = $1", [placeId]);
      await query("DELETE FROM location_catalog WHERE id = $1", [placeId]);
    }
  });

  await check("totals are in the currency of the trip", async () => {
    const trip = await newTrip(1000);
    await ok(owner, "POST", `/${trip}/budget/expenses`, { title: "Taxi", categoryId: "transport", amount: 100, currency: "BYN" });
    await ok(owner, "POST", `/${trip}/budget/expenses`, { title: "Museum", categoryId: "transport", amount: 100, currency: "USD" });
    const expected = 100 + convertCurrency(100, "USD", "BYN");
    const budget = await budgetOf(owner, trip);
    assert.equal(budget.total_spent, expected);
    assert.equal(spentOf(budget, "transport"), expected);
    assert.deepEqual(budget.expenses.map((expense: any) => `${expense.amount} ${expense.currency}`).sort(), ["100 BYN", "100 USD"]);
    const stored = await queryOne<{ spent_amount: string }>(
      "SELECT spent_amount FROM budget_categories WHERE trip_id = $1 AND id = 'transport'",
      [trip]
    );
    assert.equal(Number(stored!.spent_amount), expected);
    assert.equal((await budgetOf(curator, trip)).total_spent, expected);

    // Cents add up exactly: spending the whole plan is not overspending.
    const exact = await newTrip(0.3);
    await ok(owner, "POST", `/${exact}/budget/expenses`, { title: "Tea", categoryId: "food", amount: 0.1 });
    await ok(owner, "POST", `/${exact}/budget/expenses`, { title: "Bun", categoryId: "food", amount: 0.2 });
    for (const user of [owner, curator]) {
      const { total_spent: spent, warnings } = await budgetOf(user, exact);
      assert.deepEqual([spent, warnings], [0.3, []]);
    }
  });

  for (const [name, path] of [["budget", "/budget"], ["trip settings", ""]] as const) {
    await check(`a currency switch in the ${name} converts the whole budget and can be undone`, async () => {
      const trip = await newTrip(1000);
      await query(
        `UPDATE trips SET creation_state_json = '{"budgetAmount": 1000, "budgetCurrency": "BYN", "currentStep": 2}'::jsonb WHERE id = $1`,
        [trip]
      );
      await ok(owner, "PATCH", `/${trip}/budget`, { categories: [{ id: "food", limit: 333.33 }] });
      await ok(member, "PATCH", `/${trip}/budget/personal`, { total_budget: 777.77, categories: [{ id: "food", limit: 111.11 }] });
      await ok(member, "POST", `/${trip}/budget/expenses`, { title: "Lunch", categoryId: "food", amount: 10.01 });
      await ok(owner, "POST", `/${trip}/bookings`, {
        type: "hotel", category: "accommodation", title: "Hotel", amount: 100.01, currency: "BYN", status: "confirmed", split_with: [owner, member],
      });
      await budgetOf(owner, trip);
      const before = await amounts(trip);

      await ok(owner, "PATCH", `/${trip}${path}`, { currency: "USD" });
      const toUsd = (amount: number) => convertCurrency(amount, "BYN", "USD");
      const after = await amounts(trip);
      assert.deepEqual(
        after.trip.map((row: any) => [Number(row.total_budget), row.currency, row.planned, row.planned_currency]),
        [[toUsd(1000), "USD", toUsd(1000), "USD"]]
      );
      assert.ok(after.expenses.every((expense: any) => expense.currency === "USD"));
      for (const expense of after.expenses as any[]) {
        const shares = (after.shares as any[]).filter((share) => share.expense_id === expense.id);
        assert.equal(shares.reduce((sum, share) => sum + Math.round(Number(share.amount) * 100), 0), Math.round(Number(expense.amount) * 100));
      }
      const forMember = await budgetOf(member, trip);
      assert.equal(forMember.currency, "USD");
      assert.equal(forMember.total_budget, toUsd(777.77));
      assert.equal(limitOf(forMember, "food"), toUsd(111.11));
      assert.equal(spentOf(forMember, "food"), toUsd(10.01));
      const forOwner = await budgetOf(owner, trip);
      assert.equal(forOwner.total_budget, toUsd(1000));
      assert.equal(limitOf(forOwner, "food"), toUsd(333.33));

      for (const currency of ["RUB", "EUR", "BYN"]) await ok(owner, "PATCH", `/${trip}${path}`, { currency });
      await budgetOf(owner, trip);
      assert.deepEqual(await amounts(trip), before);
    });
  }

  await check("an amount edited after a switch is converted from the edited value", async () => {
    const trip = await newTrip(1000);
    await ok(owner, "PATCH", `/${trip}/budget`, { currency: "USD" });
    await ok(owner, "PATCH", `/${trip}/budget`, { total_budget: 500 });
    await ok(owner, "PATCH", `/${trip}/budget`, { currency: "BYN" });
    assert.equal((await budgetOf(owner, trip)).total_budget, convertCurrency(500, "USD", "BYN"));
    // An explicit sum in the same request is taken as it is.
    await ok(owner, "PATCH", `/${trip}/budget`, { currency: "EUR", total_budget: 250 });
    const budget = await budgetOf(owner, trip);
    assert.deepEqual([budget.total_budget, budget.currency], [250, "EUR"]);
  });

  await check("the limit of a budget is the same sum in every currency", async () => {
    const trip = await newTrip();
    const personal = (total: number) => ({ total_budget: total, categories: [{ id: "food", limit: total }] });
    const expense = (amount: number) => ({ title: "Big", categoryId: "other", amount });
    assert.equal((await call(owner, "PATCH", `/${trip}/budget/personal`, personal(1_000_000))).status, 200);
    for (const [path, body] of [
      ["/personal", personal(1_000_001)],
      ["/personal", { total_budget: 1, categories: [{ id: "food", limit: 1_000_001 }] }],
      ["", { total_budget: 1_000_001 }],
      // A sum with a few extra zeros is explained in the same way.
      ["/personal", personal(20_000_000_000)],
    ] as const) {
      const refused = await call(owner, "PATCH", `/${trip}/budget${path}`, body);
      assert.deepEqual([refused.status, refused.body.code], [400, "BUDGET_CAP_EXCEEDED"]);
    }
    for (const amount of [1_000_001, 20_000_000_000]) {
      const refused = await call(owner, "POST", `/${trip}/budget/expenses`, expense(amount));
      assert.deepEqual([refused.status, refused.body.code], [400, "BUDGET_CAP_EXCEEDED"]);
    }

    await ok(owner, "PATCH", `/${trip}/budget`, { currency: "RUB" });
    const inRub = (await budgetOf(owner, trip)).total_budget;
    assert.equal(inRub, convertCurrency(1_000_000, "BYN", "RUB"));
    // What the switch has produced can be saved again.
    await ok(owner, "PATCH", `/${trip}/budget/personal`, personal(inRub));
    await ok(owner, "POST", `/${trip}/budget/expenses`, expense(1_100_000));
    assert.equal((await call(owner, "PATCH", `/${trip}/budget/personal`, personal(Math.ceil(inRub * 1.01)))).status, 400);
    await ok(owner, "PATCH", `/${trip}/budget`, { currency: "EUR" });
    assert.equal((await call(owner, "POST", `/${trip}/budget/expenses`, expense(900_000))).status, 400);
  });

  await check("a very large transport cost is refused and a stored one does not break the budget", async () => {
    const trip = await newTrip();
    const { membership_id: membershipId } = (await queryOne<{ membership_id: string }>(
      "SELECT membership_id FROM trip_members WHERE trip_id = $1 AND user_id = $2",
      [trip, member]
    ))!;
    const refused = await call(member, "PUT", `/${trip}/participant-transport/${membershipId}`, {
      revision: 0, originQuery: "Minsk", destinationQuery: "Brest",
      outboundAt: "2027-05-10T08:00:00Z", returnAt: "2027-05-14T08:00:00Z",
      mode: "bus", currency: "BYN", estimatedCost: 1_000_001,
    });
    assert.deepEqual([refused.status, refused.body.code], [400, "PARTICIPANT_TRANSPORT_COST_TOO_HIGH"]);

    await setOwnTransport(trip, 50_000_000.55);
    assert.equal((await budgetOf(member, trip)).total_spent, 50000000.55);
    assert.equal((await budgetOf(curator, trip)).total_spent, 50000000.55);
    // Any other change of the budget still works.
    await ok(owner, "POST", `/${trip}/budget/expenses`, { title: "Tea", categoryId: "food", amount: 3 });
    assert.equal((await budgetOf(owner, trip)).total_spent, 3);
  });

  await check("a repeated request records one expense", async () => {
    const trip = await newTrip();
    const expense = { id: randomUUID(), title: "Taxi", categoryId: "transport", amount: 20 };
    const replies = await Promise.all([1, 2, 3].map(() => call(owner, "POST", `/${trip}/budget/expenses`, expense)));
    assert.deepEqual(replies.map((reply) => [reply.status, reply.body.id]), replies.map(() => [201, expense.id]));
    assert.equal((await budgetOf(owner, trip)).total_spent, 20);
    // The id of someone else's expense is not an answer about it.
    const foreign = await call(member, "POST", `/${trip}/budget/expenses`, expense);
    assert.deepEqual([foreign.status, foreign.body.code], [409, "BUDGET_EXPENSE_ID_TAKEN"]);
    // Two purchases with the same name are two expenses.
    await ok(owner, "POST", `/${trip}/budget/expenses`, { ...expense, id: randomUUID() });
    assert.equal((await budgetOf(owner, trip)).total_spent, 40);
  });

  await check("a repeated request records one payment", async () => {
    const trip = await newTrip();
    const payment = { id: randomUUID(), type: "hotel", category: "accommodation", title: "Room", amount: 50, currency: "BYN", status: "confirmed" };
    const replies = await Promise.all([1, 2, 3].map(() => call(owner, "POST", `/${trip}/bookings`, payment)));
    assert.deepEqual(replies.map((reply) => [reply.status, reply.body.id]), replies.map(() => [201, payment.id]));
    assert.equal((await budgetOf(owner, trip)).total_spent, 50);
    // An id of another trip is not an answer about its booking.
    const foreign = await call(owner, "POST", `/${await newTrip()}/bookings`, payment);
    assert.deepEqual([foreign.status, foreign.body.code], [409, "BOOKING_ID_TAKEN"]);
  });

  await check("a booking is changed or deleted by its payer or by the organizer", async () => {
    const trip = await newTrip();
    const book = async (user: string) =>
      (await ok(user, "POST", `/${trip}/bookings`, { type: "hotel", category: "accommodation", title: "Room", amount: 50, currency: "BYN", status: "confirmed" })).id;
    const byOwner = await book(owner);
    const refused = await call(member, "DELETE", `/${trip}/bookings/${byOwner}`);
    assert.deepEqual([refused.status, refused.body.code], [403, "BOOKING_PAYER_FORBIDDEN"]);
    for (const body of [{ status: "cancelled" }, { paid_by: member }, { paidBy: member, amount: 1 }]) {
      const change = await call(member, "PATCH", `/${trip}/bookings/${byOwner}`, body);
      assert.deepEqual([change.status, change.body.code], [403, "BOOKING_PAYER_FORBIDDEN"], JSON.stringify(body));
    }
    assert.equal((await budgetOf(curator, trip)).total_spent, 50);
    const byMember = await book(member);
    await ok(member, "PATCH", `/${trip}/bookings/${byMember}`, { amount: 60 });
    await ok(owner, "PATCH", `/${trip}/bookings/${byMember}`, { amount: 70 });
    assert.equal((await budgetOf(curator, trip)).total_spent, 120);
    assert.equal((await call(member, "DELETE", `/${trip}/bookings/${byMember}`)).status, 204);
    const anotherByMember = await book(member);
    assert.equal((await call(owner, "DELETE", `/${trip}/bookings/${anotherByMember}`)).status, 204);
    assert.equal((await call(owner, "DELETE", `/${trip}/bookings/${byOwner}`)).status, 204);
    assert.equal((await budgetOf(curator, trip)).total_spent, 0);
  });

  await check("the limit of a payment is the same sum in every currency", async () => {
    const trip = await newTrip();
    const payment = (amount: number, currency: string, status = "confirmed") =>
      ({ type: "hotel", category: "accommodation", title: "Room", amount, currency, status });
    const booking = await ok(owner, "POST", `/${trip}/bookings`, payment(convertCurrency(1_000_000, "BYN", "RUB"), "RUB"));
    for (const [amount, currency] of [[1_000_001, "BYN"], [1_000_000, "EUR"], [20_000_000_000, "RUB"]] as const) {
      const created = await call(owner, "POST", `/${trip}/bookings`, payment(amount, currency));
      assert.deepEqual([created.status, created.body.code], [400, "BUDGET_CAP_EXCEEDED"], `${amount} ${currency}`);
      const changed = await call(owner, "PATCH", `/${trip}/bookings/${booking.id}`, { amount, currency });
      assert.deepEqual([changed.status, changed.body.code], [400, "BUDGET_CAP_EXCEEDED"], `${amount} ${currency}`);
    }
    assert.equal((await call(owner, "POST", `/${trip}/bookings`, payment(10, "GBP"))).status, 400);
    // A sum above the limit that is stored already does not stop the other changes.
    await query("UPDATE trip_bookings SET amount = 90000000 WHERE id = $1", [booking.id]);
    await ok(owner, "PATCH", `/${trip}/bookings/${booking.id}`, { status: "cancelled" });
    assert.equal((await budgetOf(owner, trip)).total_spent, 0);
  });

  await check("a payment shared with somebody who left can still be cancelled", async () => {
    const trip = await newTrip();
    const shared = { type: "hotel", category: "accommodation", title: "Room", amount: 50, currency: "BYN", splitWith: [owner, member] };
    const booking = await ok(owner, "POST", `/${trip}/bookings`, { ...shared, status: "confirmed" });
    await query("DELETE FROM trip_members WHERE trip_id = $1 AND user_id = $2", [trip, member]);
    await ok(owner, "PATCH", `/${trip}/bookings/${booking.id}`, { status: "cancelled" });
    assert.equal((await budgetOf(curator, trip)).total_spent, 0);
    // Nobody from outside the trip can be added, also not the one who left.
    const refused = await call(owner, "POST", `/${trip}/bookings`, shared);
    assert.deepEqual([refused.status, refused.body.code], [400, "BOOKING_PARTICIPANT_NOT_FOUND"]);
  });

  await check("a new trip starts in BYN", async () => {
    const created = await ok(owner, "POST", "", { name: "New trip", description: "" });
    trips.push(created.id);
    assert.equal(created.currency, "BYN");
    assert.equal((await budgetOf(owner, created.id)).currency, "BYN");
    assert.equal((await call(owner, "PATCH", `/${created.id}`, { currency: "GBP" })).status, 400);
  });

  console.log(`${passed} passed`);
} finally {
  await pool.query("DELETE FROM trips WHERE id = ANY($1::text[])", [trips]);
  await pool.query("DELETE FROM users WHERE id = ANY($1::text[])", [[owner, member, curator]]);
  server.close();
  server.closeAllConnections();
  await pool.end();
}
