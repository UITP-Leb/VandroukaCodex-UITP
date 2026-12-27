/**
 * Paid periods and the plan that counts: a change of tier, group and personal access,
 * renewals at the end of a month, unfinished payments, and the switches of the QA stack.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env.JWT_SECRET ??= "billing-test-secret-0123456789abcdef";
process.env.SERVICE_TOKEN ??= "billing-test-token-0123456789abcdef";
process.env.APP_ENV = "qa";
process.env.BILLING_PROVIDER = "mock";
process.env.SMTP_HOST = "";

const { createApp } = await import("../src/app.js");
const { signAccess } = await import("../src/auth/jwt.js");
const { periodEnd } = await import("../src/billing/service.js");
const { pool, query, queryOne } = await import("../src/db.js");

const server = http.createServer(createApp(["http://localhost:3000"]));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

const users: string[] = [];
const trips: string[] = [];

async function newUser(): Promise<string> {
  const id = randomUUID();
  await query("INSERT INTO users (id, email, password_hash, name, is_verified) VALUES ($1, $2, 'not-a-login-hash', 'Payer', true)", [
    id,
    `${id}@example.test`,
  ]);
  users.push(id);
  return id;
}

async function newTrip(owner: string, ...members: string[]): Promise<string> {
  const id = randomUUID();
  await query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency)
     VALUES ($1, $2, 'billing', '', 'group', 'active', 'BYN')`,
    [id, owner]
  );
  for (const user of [owner, ...members]) {
    await query("INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1, $2, $3, 'ready')", [
      id,
      user,
      user === owner ? "organizer" : "member",
    ]);
  }
  trips.push(id);
  return id;
}

type Reply = { status: number; body: any };
async function call(user: string, method: string, path: string, body?: unknown, language = "ru"): Promise<Reply> {
  const response = await fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      "accept-language": language,
      authorization: `Bearer ${signAccess({ sub: user, email: `${user}@example.test` } as Parameters<typeof signAccess>[0])}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function checkout(user: string, tier: "PAID" | "ESCORT", tripId?: string): Promise<string> {
  const reply = await call(user, "POST", "/billing/checkout", {
    tier,
    period: "monthly",
    paymentMethod: "card",
    targetKind: tripId ? "trip" : "user",
    tripId: tripId ?? null,
    idempotencyKey: `test-${randomUUID()}`,
  });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return reply.body.payment.id;
}

async function confirm(user: string, paymentId: string) {
  const reply = await call(user, "POST", `/billing/mock/payments/${paymentId}/resolve`, { outcome: "paid" });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
}

const pay = async (user: string, tier: "PAID" | "ESCORT", tripId?: string) => confirm(user, await checkout(user, tier, tripId));

type Period = { start: number; end: number };
async function periods(user: string): Promise<Partial<Record<"PAID" | "ESCORT", Period>>> {
  const rows = await query<{ tier: "PAID" | "ESCORT"; current_period_start: string; current_period_end: string }>(
    "SELECT tier, current_period_start, current_period_end FROM billing_subscriptions WHERE user_id = $1 AND status = 'active'",
    [user]
  );
  return Object.fromEntries(
    rows.map((row) => [row.tier, { start: Date.parse(row.current_period_start), end: Date.parse(row.current_period_end) }])
  );
}

const near = (actual: number | undefined, expected: Date | number, message: string) =>
  assert.ok(actual !== undefined && Math.abs(actual - Number(expected)) < 10_000, `${message}: ${actual && new Date(actual).toISOString()}`);

const tierOf = async (user: string, tripId: string) => {
  const reply = await call(user, "GET", `/billing/access/${tripId}`);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return `${reply.body.tier} ${reply.body.source}`;
};

let passed = 0;
async function check(name: string, body: () => Promise<void>) {
  await body();
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  await check("a subscription of the 31st returns to the last day of longer months", async () => {
    const begin = new Date("2027-01-31T09:00:00Z");
    const ends: string[] = [];
    for (let end = begin; ends.length < 5; ) {
      end = periodEnd(end, "monthly", begin);
      ends.push(end.toISOString().slice(0, 10));
    }
    assert.deepEqual(ends, ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31", "2027-06-30"]);
    assert.equal(periodEnd(new Date("2027-04-15T09:00:00Z"), "monthly", begin).toISOString(), "2027-05-15T09:00:00.000Z");
    assert.equal(periodEnd(new Date("2028-02-29T09:00:00Z"), "annual").toISOString(), "2029-02-28T09:00:00.000Z");
    // One o'clock on 1 March in Minsk is still February in UTC.
    assert.equal(periodEnd(new Date("2027-02-28T22:00:00Z"), "monthly").toISOString(), "2027-03-31T22:00:00.000Z");
  });

  await check("a month of the higher plan leaves the months of the lower one in place", async () => {
    const user = await newUser();
    for (let month = 0; month < 6; month += 1) await pay(user, "PAID");
    const before = (await periods(user)).PAID!;
    await pay(user, "ESCORT");
    const { PAID, ESCORT } = await periods(user);
    near(ESCORT?.end, periodEnd(new Date(), "monthly"), "ESCORT lasts one month");
    near(PAID?.end, before.end + (ESCORT!.end - ESCORT!.start), "PAID waits for that month");
    let me = (await call(user, "GET", "/billing/me")).body;
    assert.equal(me.tier, "ESCORT");
    near(Date.parse(me.subscription.endDate), ESCORT!.end, "the shown date belongs to the shown plan");

    await query("UPDATE billing_subscriptions SET current_period_start = now() - interval '2 days', current_period_end = now() - interval '1 day' WHERE user_id = $1 AND tier = 'ESCORT'", [user]);
    me = (await call(user, "GET", "/billing/me")).body;
    assert.equal(me.tier, "PAID");
    const expired = await queryOne<{ status: string }>("SELECT status FROM billing_subscriptions WHERE user_id = $1 AND tier = 'ESCORT'", [user]);
    assert.equal(expired?.status, "expired");
  });

  await check("a month of the lower plan begins after the higher one", async () => {
    const user = await newUser();
    await pay(user, "ESCORT");
    const escort = (await periods(user)).ESCORT!;
    await pay(user, "PAID");
    await pay(user, "PAID");
    const after = await periods(user);
    assert.deepEqual(after.ESCORT, escort);
    near(after.PAID?.start, escort.end, "PAID begins when ESCORT ends");
    const first = periodEnd(new Date(escort.end), "monthly");
    near(after.PAID?.end, periodEnd(first, "monthly", new Date(escort.end)), "PAID lasts two months");
    assert.equal((await call(user, "GET", "/billing/me")).body.tier, "ESCORT");
    // A second month of ESCORT moves the waiting PAID as a whole.
    await pay(user, "ESCORT");
    const moved = await periods(user);
    near(moved.PAID?.start, moved.ESCORT!.end, "PAID still begins when ESCORT ends");
    near(moved.PAID!.end - moved.PAID!.start, after.PAID!.end - after.PAID!.start, "PAID keeps its length");
  });

  await check("personal and group plans add up to the higher one", async () => {
    const [organizer, free, escorted] = [await newUser(), await newUser(), await newUser()];
    const tripId = await newTrip(organizer, free, escorted);
    await pay(organizer, "PAID");
    await pay(escorted, "ESCORT");
    assert.equal((await call(organizer, "PATCH", `/billing/trips/${tripId}/mode`, { mode: "organizer" })).status, 200);
    assert.equal(await tierOf(organizer, tripId), "PAID user");
    assert.equal(await tierOf(free, tripId), "FREE free");
    const request = {
      subtype: "hotel",
      tripId,
      contact: { name: "Payer", email: "payer@example.test", phone: "+375290000000" },
    };
    assert.equal((await call(organizer, "POST", "/escort-requests", request)).status, 402);
    const unreadable = await call(organizer, "POST", "/escort-requests", { ...request, tripId: "zero\0byte" });
    assert.deepEqual([unreadable.status, unreadable.body.code], [400, "INVALID_REQUEST"]);

    await pay(organizer, "ESCORT", tripId);
    assert.equal(await tierOf(organizer, tripId), "ESCORT trip");
    assert.equal(await tierOf(free, tripId), "ESCORT trip");
    assert.equal(await tierOf(escorted, tripId), "ESCORT user");
    const accepted = await call(organizer, "POST", "/escort-requests", request);
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));

    // The switch of the QA stack raises a free account and never lowers a paid one.
    for (const user of [organizer, free, escorted]) {
      assert.equal((await call(user, "PATCH", "/billing/qa/paid-mode", { enabled: true })).status, 200);
    }
    assert.equal(await tierOf(organizer, tripId), "ESCORT trip");
    assert.equal(await tierOf(escorted, tripId), "ESCORT user");
    assert.equal((await call(escorted, "GET", "/billing/me")).body.tier, "ESCORT");
    assert.equal((await call(free, "GET", "/billing/me")).body.tier, "PAID");
  });

  await check("reading the plan does not close a period that a payment is extending", async () => {
    const user = await newUser();
    await pay(user, "PAID");
    await query("UPDATE billing_subscriptions SET current_period_start = now() - interval '40 days', current_period_end = now() - interval '1 minute' WHERE user_id = $1", [user]);
    const payment = await pool.connect();
    try {
      await payment.query("BEGIN");
      await payment.query("UPDATE billing_subscriptions SET current_period_end = now() + interval '30 days' WHERE user_id = $1", [user]);
      const reading = call(user, "GET", "/billing/me");
      for (let waited = 0; ; waited += 1) {
        const blocked = await query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'UPDATE billing_subscriptions%'");
        if (blocked.length > 0) break;
        assert.ok(waited < 100, "the reader never met the payment");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await payment.query("COMMIT");
      assert.equal((await reading).body.tier, "PAID");
    } finally {
      payment.release();
    }
    assert.ok((await periods(user)).PAID, "the extended period stays active");
  });

  await check("an abandoned group payment stops blocking the group, a late confirmation still counts", async () => {
    const organizer = await newUser();
    const tripId = await newTrip(organizer);
    const mode = (value: string) => call(organizer, "PATCH", `/billing/trips/${tripId}/mode`, { mode: value });
    assert.equal((await mode("organizer")).status, 200);
    const paymentId = await checkout(organizer, "PAID", tripId);
    const refused = await mode("individual");
    assert.deepEqual([refused.status, refused.body.code], [409, "GROUP_PAYMENT_PENDING"]);
    await query("UPDATE billing_payments SET created_at = now() - interval '25 hours' WHERE id = $1", [paymentId]);
    assert.equal((await mode("individual")).status, 200);

    await confirm(organizer, paymentId);
    assert.equal(await tierOf(organizer, tripId), "PAID trip");
    const active = await mode("individual");
    assert.deepEqual([active.status, active.body.code], [409, "GROUP_SUBSCRIPTION_ACTIVE"]);
  });

  await check("the refusals of the payment page come in the language of the site", async () => {
    const organizer = await newUser();
    const member = await newUser();
    const tripId = await newTrip(organizer, member);
    const spoken = async (name: string, user: string, method: string, path: string, body?: unknown) => {
      const answers = await Promise.all(["ru", "be", "en", "zh"].map((language) => call(user, method, path, body, language)));
      const texts = answers.map((answer) => String(answer.body.error));
      assert.ok(answers.every((answer) => answer.status >= 400), `${name}: ${JSON.stringify(answers)}`);
      assert.match(texts[0]!, /[а-я]/i, name);
      assert.match(texts[2]!, /^[\x20-\x7e]+$/, name);
      assert.match(texts[3]!, /[\u4e00-\u9fff]/, name);
      assert.equal(new Set(texts).size, 4, `${name}: ${texts.join(" | ")}`);
    };
    const modePath = `/billing/trips/${tripId}/mode`;
    const groupPayment = () => ({ tier: "PAID", period: "monthly", paymentMethod: "card", targetKind: "trip", tripId, idempotencyKey: randomUUID() });
    await spoken("mode chosen by a member", member, "PATCH", modePath, { mode: "organizer" });
    await spoken("group payment before the mode", organizer, "POST", "/billing/checkout", groupPayment());
    await spoken("group payment by a member", member, "POST", "/billing/checkout", groupPayment());
    assert.equal((await call(organizer, "PATCH", modePath, { mode: "organizer" })).status, 200);
    await checkout(organizer, "PAID", tripId);
    await spoken("mode changed during a payment", organizer, "PATCH", modePath, { mode: "individual" });
    await spoken("unknown payment", organizer, "GET", `/billing/payments/${randomUUID()}`);
  });

  await check("test switches exist only where the environment says so", async () => {
    const user = await newUser();
    assert.equal((await call(user, "PATCH", "/billing/qa/paid-mode", { enabled: true })).body.tier, "PAID");
    const saved = { APP_ENV: process.env.APP_ENV, CORS_ORIGIN: process.env.CORS_ORIGIN };
    try {
      process.env.CORS_ORIGIN = "https://app.example.test,http://localhost:3000";
      for (const mode of ["production", "development"]) {
        process.env.APP_ENV = mode;
        assert.equal((await call(user, "PATCH", "/billing/qa/paid-mode", { enabled: true })).status, 404, mode);
        const me = (await call(user, "GET", "/billing/me")).body;
        assert.deepEqual([me.tier, me.qaPaidOverride, me.provider.qaPlanSwitchAvailable], ["FREE", false, false], mode);
        assert.equal(me.provider.localPaidShortcutAvailable, mode !== "production", mode);
      }
      process.env.APP_ENV = "production";
      assert.equal((await call(user, "POST", "/billing/local/paid", {})).status, 404);
      assert.equal((await call(user, "GET", "/billing/me")).body.tier, "FREE");
      process.env.APP_ENV = "development";
      assert.equal((await call(user, "POST", "/billing/local/paid", {})).body.tier, "PAID");
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  console.log(`Billing: ${passed} passed`);
} finally {
  await pool.query("DELETE FROM trips WHERE id = ANY($1::text[])", [trips]);
  await pool.query("DELETE FROM users WHERE id = ANY($1::text[])", [users]);
  server.close();
  server.closeAllConnections();
  await pool.end();
}
