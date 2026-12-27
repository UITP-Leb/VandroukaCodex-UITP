/**
 * The group chat over HTTP and WebSocket: who receives an event, repeated requests,
 * the read mark, and what stays behind when a participant leaves.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";

process.env.JWT_SECRET ??= "group-chat-test-secret-0123456789abc";
process.env.SERVICE_TOKEN ??= "group-chat-test-token-0123456789abc";
process.env.WS_MEMBERSHIP_RECHECK_MS = "5000";

const { createApp } = await import("../src/app.js");
const { signAccess } = await import("../src/auth/jwt.js");
const { pool, query, queryOne } = await import("../src/db.js");
const { attachWebSocketServer } = await import("../src/ws/upgrade.js");

const server = http.createServer(createApp(["http://localhost:3000"]));
const sockets = attachWebSocketServer(server);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;

const tripId = randomUUID();
const [anna, boris, vera] = [randomUUID(), randomUUID(), randomUUID()];
const tokenOf = (user: string) =>
  signAccess({ sub: user, email: `${user}@example.test` } as Parameters<typeof signAccess>[0]);

async function call(user: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`http://127.0.0.1:${port}/api/trips/${tripId}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${tokenOf(user)}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

type Event = { type: string } & Record<string, any>;
interface Connection {
  events: Event[];
  closed: () => number | null;
  send: (message: unknown) => void;
  close: () => void;
  has: (type: string, match?: (event: Event) => boolean) => boolean;
}

async function waitFor(what: string, condition: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Did not happen: ${what}`);
}

async function connect(user: string): Promise<Connection> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(tokenOf(user))}&tripId=${tripId}`);
  const events: Event[] = [];
  let closed: number | null = null;
  ws.on("message", (data) => events.push(JSON.parse(data.toString()) as Event));
  ws.on("close", (code) => { closed = code; });
  ws.on("error", () => undefined);
  const connection: Connection = {
    events,
    closed: () => closed,
    send: (message) => ws.send(JSON.stringify(message)),
    close: () => ws.close(1000),
    has: (type, match = () => true) => events.some((event) => event.type === type && match(event)),
  };
  await waitFor("the connection opens", () => connection.has("online_users"));
  return connection;
}

/** Everything sent before this point has been handled when it returns. */
async function settle(...connections: Connection[]) {
  for (const connection of connections) {
    const pongs = connection.events.filter((event) => event.type === "pong").length;
    connection.send({ type: "ping" });
    await waitFor("pong", () => connection.events.filter((event) => event.type === "pong").length > pongs);
  }
}

let passed = 0;
async function check(name: string, body: () => Promise<void>) {
  await body();
  passed += 1;
  console.log(`PASS ${name}`);
}

const say = async (user: string, text: string, extra: Record<string, unknown> = {}) => {
  const reply = await call(user, "POST", "/messages", { text, ...extra });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return reply.body as { id: string; text: string };
};

try {
  for (const [id, name, paid] of [[anna, "Anna", true], [boris, "Boris", true], [vera, "Vera", false]] as const) {
    await query(
      `INSERT INTO users (id, email, password_hash, name, is_verified, qa_paid_override)
       VALUES ($1, $2, 'not-a-login-hash', $3, true, $4)`,
      [id, `${id}@example.test`, name, paid]
    );
  }
  await query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, currency)
     VALUES ($1, $2, 'chat', '', 'group', 'active', 'BYN')`,
    [tripId, anna]
  );
  for (const [id, role] of [[anna, "organizer"], [boris, "member"], [vera, "member"]]) {
    await query("INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1, $2, $3, 'ready')", [tripId, id, role]);
  }

  await check("a message and a poll reach every device, the author's own included", async () => {
    const [laptop, friend] = [await connect(anna), await connect(boris)];
    const message = await say(anna, "hello");
    const poll = await call(anna, "POST", "/polls", { question: "When?", options: ["Now", "Later"] });
    assert.equal(poll.status, 200);
    for (const connection of [laptop, friend]) {
      for (const id of [message.id, poll.body.id]) {
        await waitFor("new_message", () => connection.has("new_message", (event) => event.message.id === id));
      }
    }
    laptop.close();
    friend.close();
  });

  await check("a repeated request returns the stored message", async () => {
    const friend = await connect(boris);
    const clientMessageKey = randomUUID();
    const replies = await Promise.all([1, 2, 3].map(() => say(anna, "only once", { clientMessageKey })));
    assert.equal(new Set(replies.map((reply) => reply.id)).size, 1);
    const pollBody = { question: "Only once?", options: ["Yes", "No"], clientMessageKey: randomUUID() };
    const polls = [await call(anna, "POST", "/polls", pollBody), await call(anna, "POST", "/polls", pollBody)];
    assert.equal(polls[0]!.body.id, polls[1]!.body.id);
    // The key belongs to its author, and messages without a key are always new.
    const other = await say(boris, "only once", { clientMessageKey });
    assert.notEqual(other.id, replies[0]!.id);
    assert.notEqual((await say(anna, "twice")).id, (await say(anna, "twice")).id);
    await settle(friend);
    const announced = friend.events.filter((event) => event.type === "new_message").map((event) => event.message.text);
    assert.deepEqual(announced.sort(), ["Only once?", "only once", "only once", "twice", "twice"].sort());
    friend.close();
  });

  await check("a member without the paid plan gets the trip's updates but no chat", async () => {
    const [guest, friend] = [await connect(vera), await connect(boris)];
    assert.equal((await call(vera, "GET", "/messages")).status, 402);
    const message = await say(anna, "for the chat only");
    await call(boris, "POST", `/messages/${message.id}/reactions`, { emoji: "👍" });
    await call(anna, "PATCH", `/messages/${message.id}`, { text: "edited" });
    assert.equal((await call(anna, "PATCH", "/creation", { onboardingCompleted: true })).status, 200);
    await waitFor("the trip's update", () => guest.has("creation_state_updated"));
    await waitFor("the edit", () => friend.has("message_updated"));
    await settle(guest);
    const chatEvents = ["new_message", "message_updated", "message_deleted", "reaction_updated", "poll_voted"];
    assert.deepEqual(guest.events.filter((event) => chatEvents.includes(event.type)), []);

    // The plan is looked at again while the connection stays open.
    await query("UPDATE users SET qa_paid_override = true WHERE id = $1", [vera]);
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    const later = await say(anna, "after the payment");
    await waitFor("chat after the payment", () => guest.has("new_message", (event) => event.message.id === later.id));
    guest.close();
    friend.close();
  });

  await check("the people invited in the wizard are named to the organizer only", async () => {
    const [organizer, friend] = [await connect(anna), await connect(boris)];
    const emailInvites = [{ id: "one", email: "wizard-guest@example.test" }];
    const saved = await call(anna, "PATCH", "/creation", { emailInvites });
    assert.deepEqual(saved.body.emailInvites, emailInvites);
    await waitFor("the organizer's update", () =>
      organizer.has("creation_state_updated", (event) => event.creationState.emailInvites[0]?.email === emailInvites[0]!.email));
    await waitFor("the member's update", () =>
      friend.has("creation_state_updated", (event) => event.creationState.emailInvites.length === 1));
    const dismissed = { routePlanning: { dismissedSuggestedPlaceIds: ["qa-place"] } };
    const seen = [
      (await call(boris, "GET", "")).body.creationState,
      (await call(boris, "GET", "/creation")).body,
      (await call(boris, "PATCH", "/creation", dismissed)).body,
    ];
    for (const state of seen) assert.deepEqual(state.emailInvites, [{}]);
    assert.deepEqual((await call(anna, "GET", "")).body.creationState.emailInvites, emailInvites);
    await settle(friend);
    assert.ok(!JSON.stringify(friend.events).includes("wizard-guest"));
    organizer.close();
    friend.close();
  });

  await check("the read mark only moves forward", async () => {
    const older = await say(boris, "older");
    const newer = await say(boris, "newer");
    const mark = async () => (await call(anna, "GET", "/messages/read")).body.last_read_message_id;
    for (const [reported, expected] of [[older.id, older.id], [newer.id, newer.id], [older.id, newer.id], [randomUUID(), newer.id]]) {
      assert.equal((await call(anna, "POST", "/messages/read", { last_read_message_id: reported })).status, 204);
      assert.equal(await mark(), expected);
    }
    await query("UPDATE message_reads SET last_read_message_id = NULL WHERE trip_id = $1 AND user_id = $2", [tripId, anna]);
    await call(anna, "POST", "/messages/read", { last_read_message_id: older.id });
    assert.equal(await mark(), older.id);
  });

  await check("unread messages are counted without opening the chat", async () => {
    const unread = async (user: string) => (await call(user, "GET", "/messages/read")).body.unread_count;
    const last = await say(boris, "before the count");
    await call(anna, "POST", "/messages/read", { last_read_message_id: last.id });
    assert.equal(await unread(anna), 0);
    const hidden = await say(boris, "to be deleted");
    await say(boris, "stays");
    await say(anna, "an own message");
    await query(
      `INSERT INTO messages (id, trip_id, user_id, user_name, text, type) VALUES ($1, $2, $3, 'System', 'joined', 'system')`,
      [randomUUID(), tripId, boris]
    );
    assert.equal(await unread(anna), 2);
    assert.equal((await call(boris, "DELETE", `/messages/${hidden.id}`)).status, 204);
    assert.equal(await unread(anna), 1);
    // The marked message was deleted later: the count still starts from its place.
    assert.equal((await call(boris, "DELETE", `/messages/${last.id}`)).status, 204);
    assert.equal(await unread(anna), 1);
    // Somebody who has never opened the chat has the whole history before them.
    await query("DELETE FROM message_reads WHERE trip_id = $1 AND user_id = $2", [tripId, vera]);
    assert.ok((await unread(vera)) > 3);
  });

  await check("earlier messages show the present picture of their author", async () => {
    await query("UPDATE users SET avatar = '/media/old.webp' WHERE id = $1", [boris]);
    const message = await say(boris, "with a picture");
    const shown = async () =>
      (await call(anna, "GET", "/messages")).body.items.find((item: { id: string }) => item.id === message.id).user_avatar;
    assert.equal(await shown(), "/media/old.webp");
    await query("UPDATE users SET avatar = '/media/new.webp' WHERE id = $1", [boris]);
    assert.equal(await shown(), "/media/new.webp");
    await query("UPDATE users SET avatar = NULL WHERE id = $1", [boris]);
    assert.ok(!(await shown()));
  });

  await check("messages of one connection are handled in order", async () => {
    const [phone, friend] = [await connect(anna), await connect(boris)];
    for (let index = 0; index < 15; index += 1) {
      phone.send({ type: "location_share", lat: 53.9, lng: 27.5 });
      phone.send({ type: "location_off" });
    }
    await settle(phone);
    const order = friend.events.filter((event) => event.type.startsWith("location_")).map((event) => event.type);
    assert.deepEqual(order, Array.from({ length: 30 }, (_, index) => (index % 2 ? "location_off" : "location_update")));
    const late = await connect(boris);
    await waitFor("an empty list of positions", () => late.has("locations_snapshot", (event) => event.locations.length === 0));
    for (const connection of [phone, friend, late]) connection.close();
  });

  await check("a position, a pending answer and an unfinished message end with the connection they came from", async () => {
    const [phone, laptop, friend] = [await connect(anna), await connect(anna), await connect(boris)];
    phone.send({ type: "location_share", lat: 53.9, lng: 27.5 });
    phone.send({ type: "ai_typing" });
    await waitFor("the position", () => friend.has("location_update") && friend.has("ai_typing"));
    laptop.send({ type: "typing" });
    await waitFor("a message is typed", () => friend.has("typing"));
    laptop.close();
    await waitFor("the typing ends", () => friend.has("stop_typing"));
    await settle(friend);
    assert.equal(friend.has("user_offline"), false);
    assert.equal(friend.has("location_off"), false);
    phone.close();
    await waitFor("both end", () => friend.has("location_off") && friend.has("ai_stop_typing") && friend.has("user_offline"));

    // Closed at once: the point must not arrive after its connection has gone.
    const hasty = await connect(anna);
    hasty.send({ type: "location_share", lat: 53.9, lng: 27.5 });
    hasty.close();
    await waitFor("it leaves", () => hasty.closed() !== null);
    await settle(friend);
    const late = await connect(boris);
    await waitFor("an empty list of positions", () => late.has("locations_snapshot", (event) => event.locations.length === 0));
    friend.close();
    late.close();
  });

  await check("a failing database does not end the connection, a removed member does lose it", async () => {
    const [phone, friend] = [await connect(anna), await connect(boris)];
    phone.send({ type: "location_share", lat: 53.9, lng: 27.5 });
    await waitFor("the position", () => friend.has("location_update"));
    const realQuery = pool.query;
    pool.query = (() => Promise.reject(new Error("the database is away"))) as typeof pool.query;
    try {
      phone.send({ type: "typing" });
      phone.send({ type: "location_off" });
      await settle(phone, friend);
    } finally {
      pool.query = realQuery;
    }
    assert.equal(phone.closed(), null);
    assert.equal(friend.closed(), null);
    await waitFor("sharing can be ended", () => friend.has("location_off"));
    // Nothing is passed on without knowing that the sender is still a member.
    assert.equal(friend.has("typing"), false);
    phone.send({ type: "typing" });
    await waitFor("the connection works again", () => friend.has("typing"));

    await query("DELETE FROM trip_members WHERE trip_id = $1 AND user_id = $2", [tripId, boris]);
    friend.send({ type: "typing" });
    await waitFor("the former member is disconnected", () => friend.closed() === 4003);
    phone.close();
  });

  console.log(`${passed} passed`);
} finally {
  await pool.query("DELETE FROM trips WHERE id = $1", [tripId]);
  await pool.query("DELETE FROM users WHERE id = ANY($1::text[])", [[anna, boris, vera]]);
  for (const client of sockets.clients) client.terminate();
  server.close();
  server.closeAllConnections();
  await pool.end();
}
