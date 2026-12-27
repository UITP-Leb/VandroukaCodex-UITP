import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { loadRuntimeEnv, logDir, repoRoot, seedManifestFile } from "./env/runtime.mjs";
import { QaReport, apiUrl, assert, sanitizeArtifactValue } from "./lib.mjs";

const runtime = loadRuntimeEnv(true);
const requireFromServer = createRequire(path.join(repoRoot, "server", "package.json"));
const { Pool } = requireFromServer("pg");
const WebSocket = requireFromServer("ws");
const report = new QaReport("smoke");
/** The group trip of the fixtures: organizer A and the member have the paid plan. */
const groupTripId = "20000000-0000-4000-8000-000000000002";

async function jsonFetch(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    signal: AbortSignal.timeout(options.timeout || 15_000),
  });
  const body = await response.json().catch(() => null);
  return { response, body };
}

async function login(email, password) {
  const { response, body } = await jsonFetch(`${apiUrl}/api/auth/login`, {
    method: "POST", body: JSON.stringify({ email, password }),
  });
  assert(response.status === 200 && body?.accessToken, `login failed for QA alias (${response.status})`);
  return body;
}

function waitForSocketOpen(socket, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} WebSocket open timeout`)), 8_000);
    socket.once("open", () => { clearTimeout(timer); resolve(); });
    socket.once("error", (error) => { clearTimeout(timer); reject(error); });
  });
}

function waitForMessage(socket, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WebSocket condition timeout")), 8_000);
    const onMessage = (raw) => {
      try {
        const message = JSON.parse(raw.toString());
        if (!predicate(message)) return;
        clearTimeout(timer); socket.off("message", onMessage); resolve(message);
      } catch { /* wait for a matching JSON message */ }
    };
    socket.on("message", onMessage);
  });
}

await report.check("service health and local routing", async () => {
  const targets = [
    [`${runtime.QA_FAKE_URL}/health`, 200], [`${runtime.QA_API_URL}/api/health`, 200],
    [`${runtime.QA_BASE_URL}/ru/auth`, 200], [`${runtime.QA_BASE_URL}/ru`, 200],
  ];
  const statuses = [];
  for (const [url, expected] of targets) {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
    assert(response.status === expected, `${new URL(url).pathname} returned ${response.status}`);
    statuses.push(response.status);
  }
  return { statuses };
});

await report.check("fixture manifest and idempotent aliases", async () => {
  const manifest = JSON.parse(await fs.readFile(seedManifestFile, "utf8"));
  const pool = new Pool({ connectionString: runtime.QA_DATABASE_URL, max: 1 });
  try {
    const aliases = await pool.query("SELECT count(*)::int AS total,count(DISTINCT alias)::int AS distinct_total FROM qa_fixture_aliases");
    const foreignTourist = await pool.query(
      `SELECT count(*)::int AS count FROM route_stops WHERE source='qa-recorded' AND stop_type='attraction' AND NOT (lat BETWEEN 51 AND 56 AND lng BETWEEN 23 AND 33)`
    );
    assert(aliases.rows[0].total === aliases.rows[0].distinct_total, "duplicate fixture aliases found");
    assert(aliases.rows[0].total === manifest.aliases.length, "seed manifest alias count drift");
    assert(foreignTourist.rows[0].count === 0, "foreign tourist POI fixture found");
    return { aliases: aliases.rows[0].total, deferred: manifest.deferred.map((item) => item.alias) };
  } finally { await pool.end(); }
});

const recorded = async () => (await jsonFetch(`${runtime.QA_FAKE_URL}/events`)).body;

await report.check("verification e-mail, model and geocoder calls leave the platform", async () => {
  await jsonFetch(`${runtime.QA_FAKE_URL}/reset`, { method: "POST", body: "{}" });
  const unverified = await jsonFetch(`${apiUrl}/api/auth/login`, {
    method: "POST",
    body: JSON.stringify({ email: runtime.QA_UNVERIFIED_EMAIL, password: runtime.QA_UNVERIFIED_PASSWORD }),
  });
  assert(unverified.response.status === 403 && unverified.body?.verificationRequired, "unverified login did not use email flow");
  const organizer = await login(runtime.QA_ORGANIZER_EMAIL, runtime.QA_ORGANIZER_PASSWORD);
  const alesya = await jsonFetch(`${runtime.QA_BASE_URL}/api/ai/group-chat`, {
    method: "POST",
    headers: { authorization: `Bearer ${organizer.accessToken}` },
    body: JSON.stringify({ message: "Что посмотреть в Мире?", aiContext: { tripId: groupTripId, locale: "ru", surface: "group-chat" } }),
    timeout: 60_000,
  });
  assert(alesya.response.status === 200 && alesya.body?.reply && !alesya.body.degraded, `Alesya did not answer (${alesya.response.status})`);
  // The API remembers its answers, so an address of an earlier run would not reach the geocoder.
  const geocode = await jsonFetch(`${apiUrl}/api/geocode?q=${encodeURIComponent(`Minsk ${Date.now().toString(36)}`)}`);
  const lat = Number(geocode.body?.hit?.lat);
  const lng = Number(geocode.body?.hit?.lon);
  assert(geocode.response.status === 200 && geocode.body?.ok && lat >= 51 && lat <= 56 && lng >= 23 && lng <= 33, "geocoder fake returned an invalid Belarus point");
  const events = await recorded();
  assert(events.mail.some((item) => item.recipient === runtime.QA_UNVERIFIED_EMAIL && item.hasLocalLink), "sanitized email event missing");
  assert(events.openrouter.some((item) => item.kind === "chat" && item.model), "OpenRouter contract event missing");
  assert(events.geocode.some((item) => item.kind === "search"), "geocode event missing");
  return { mail: events.mail.length, openrouter: events.openrouter.length, geocode: events.geocode.length };
});

await report.check("trip reminder reaches the members inside the app and by e-mail", async () => {
  const pool = new Pool({ connectionString: runtime.QA_DATABASE_URL, max: 1 });
  const eventId = `qa-smoke-reminder-${Date.now()}`;
  try {
    // The scheduler is off in the QA stack, so one pass of the same code is started here.
    await pool.query(
      `INSERT INTO calendar_events(id,trip_id,date,start_time,title,type)
       SELECT $1,$2,moment::date,moment::time,'QA smoke reminder','activity'
       FROM (SELECT date_trunc('minute', timezone('Europe/Minsk', now() + interval '55 minutes')) AS moment) soon`,
      [eventId, groupTripId],
    );
    const before = (await recorded()).mail.length;
    const dispatch = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      `const { dispatchDueTripReminders } = await import("./src/notifications/tripReminders.ts");
       console.log(JSON.stringify(await dispatchDueTripReminders({ timeZone: "Europe/Minsk" })));
       process.exit(0);`,
    ], { cwd: path.join(repoRoot, "server"), env: { ...process.env, APP_ENV: "qa" }, encoding: "utf8", timeout: 60_000, windowsHide: true });
    assert(dispatch.status === 0, `reminder pass failed: ${dispatch.stderr}`);
    const letters = (await recorded()).mail.slice(before).map((item) => item.recipient);
    const inApp = await pool.query("SELECT count(DISTINCT user_id)::int AS people FROM user_notifications WHERE calendar_event_id=$1 AND type='reminder'", [eventId]);
    for (const email of [runtime.QA_ORGANIZER_EMAIL, runtime.QA_MEMBER_EMAIL]) assert(letters.includes(email), "a member got no reminder letter");
    assert(inApp.rows[0].people >= 2, `reminders inside the app: ${inApp.rows[0].people}`);
    return { letters: letters.length, inApp: inApp.rows[0].people };
  } finally {
    await pool.query("DELETE FROM user_notifications WHERE calendar_event_id=$1", [eventId]);
    await pool.query("DELETE FROM calendar_events WHERE id=$1", [eventId]);
    await pool.end();
  }
});

await report.check("two authenticated WebSocket clients synchronize", async () => {
  const organizer = await login(runtime.QA_ORGANIZER_EMAIL, runtime.QA_ORGANIZER_PASSWORD);
  const member = await login(runtime.QA_MEMBER_EMAIL, runtime.QA_MEMBER_PASSWORD);
  const tripId = groupTripId;
  const organizerSocket = new WebSocket(`${runtime.QA_WS_URL}?token=${encodeURIComponent(organizer.accessToken)}&tripId=${tripId}`);
  const memberSocket = new WebSocket(`${runtime.QA_WS_URL}?token=${encodeURIComponent(member.accessToken)}&tripId=${tripId}`);
  try {
    await Promise.all([waitForSocketOpen(organizerSocket, "organizer"), waitForSocketOpen(memberSocket, "member")]);
    const received = waitForMessage(memberSocket, (message) => message.type === "typing" && message.userId === organizer.user.id);
    organizerSocket.send(JSON.stringify({ type: "typing" }));
    const event = await received;

    // A travel plan that the member saves reaches the open page of the organizer.
    const transport = `${apiUrl}/api/trips/${tripId}/participant-transport`;
    const authorization = `Bearer ${member.accessToken}`;
    const { participants, plans } = (await jsonFetch(transport, { headers: { authorization } })).body;
    const { membershipId } = participants.find((participant) => participant.userId === member.user.id);
    const announced = waitForMessage(organizerSocket, (message) => message.type === "participant_transport_updated" && message.membershipId === membershipId);
    const saved = await jsonFetch(`${transport}/${membershipId}`, {
      method: "PUT",
      headers: { authorization },
      body: JSON.stringify({
        revision: plans.find((plan) => plan.membershipId === membershipId)?.revision ?? 0,
        originQuery: "Moscow, Russia", returnQuery: "Moscow, Russia", destinationStopId: "30000000-0000-4000-8000-000000000002",
        outboundAt: "2026-08-10T06:00:00.000Z", returnAt: "2026-08-13T18:00:00.000Z", mode: "car", confirm: true,
      }),
    });
    assert(saved.response.status === 200, `travel plan ${saved.response.status}`);
    assert((await announced).revision === saved.body.plan.revision, "the announced travel plan is not the saved one");
    return { eventTypes: [event.type, "participant_transport_updated"], senderAlias: "organizer-a", receiverAlias: "member" };
  } finally {
    organizerSocket.close(); memberSocket.close();
  }
});

const output = await report.save();
await fs.copyFile(seedManifestFile, path.join(output.artifactDir, "seed-manifest.json"));
await fs.mkdir(path.join(output.artifactDir, "logs"), { recursive: true });
for (const name of ["fake", "api", "client"]) {
  const source = path.join(logDir, `${name}.log`);
  try {
    const log = sanitizeArtifactValue(await fs.readFile(source, "utf8"));
    await fs.writeFile(path.join(output.artifactDir, "logs", `${name}.log`), log.slice(-100_000), "utf8");
  } catch { /* log may not exist if the service was externally managed */ }
}
if (output.results.some((item) => item.status === "failed")) process.exitCode = 1;
