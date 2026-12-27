import "../src/env.js";
import "./qaDatabase.js";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import nodemailer from "nodemailer";
import { signAccess } from "../src/auth/jwt.js";
import { query, queryOne } from "../src/db.js";
import { notificationsRouter } from "../src/notifications/routes.js";
import { dispatchDueTripReminders, buildReminderCopy } from "../src/notifications/tripReminders.js";
import { uuid } from "../src/lib/ids.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

type Mail = { to: string; text: string };

/** A mail server of the test: `accepts` decides about every letter. */
const mailbox = { letters: [] as Mail[], accepts: async (_mail: Mail) => true };
process.env.SMTP_HOST = "smtp.example.test";
process.env.SMTP_AUTH_REQUIRED = "false";
process.env.SMTP_RETRY_DELAY_MS = "0";
process.env.EMAIL_FROM = "qa@example.test";
// Without its own setting the letter uses the address of the site, like every other letter.
delete process.env.PUBLIC_APP_URL;
process.env.FRONTEND_URL = "https://trips.example.test/";
for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"]) delete process.env[name];
Object.assign(nodemailer, {
  createTransport: () => ({
    sendMail: async (mail: Mail) => {
      if (!await mailbox.accepts(mail)) throw new Error("mailbox unavailable");
      mailbox.letters.push(mail);
    },
  }),
});

const server = http.createServer(express().use("/notifications", notificationsRouter));

async function main() {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const userId = uuid();
  const tripId = uuid();
  const eventId = `reminder-test-${uuid()}`;
  const email = `trip-reminder-${Date.now()}@example.invalid`;
  const eventDate = "2026-08-16";
  const eventTime = "13:00"; // Europe/Minsk => 10:00Z

  const ru = buildReminderCopy({
    locale: "ru",
    offsetMinutes: 1440,
    eventTitle: "Тестовое событие",
    tripName: "Тестовая поездка",
    eventAt: new Date("2026-08-16T10:00:00.000Z"),
    timeZone: "Europe/Minsk",
  });
  assert(ru.message.includes("Через 24 часа"), "24h copy is incorrect");

  try {
    await query(
      `INSERT INTO users (id, email, password_hash, name, avatar, is_verified, profile_json, notifications_json, deleted_at)
       VALUES ($1, $2, 'test-only', 'Reminder Test', NULL, true, $3::jsonb, $4::jsonb, NULL)`,
      [
        userId,
        email,
        JSON.stringify({ language: "ru", timezone: "Europe/Minsk" }),
        JSON.stringify({ tripReminders: true, email: false }),
      ],
    );
    await query(
      `INSERT INTO trips (id, owner_id, name, description, note, total_budget, workspace_mode, settings_json, created_at, updated_at, group_status)
       VALUES ($1, $2, 'Reminder Test Trip', '', '', 0, 'solo', '{}'::jsonb, now(), now(), 'active')`,
      [tripId, userId],
    );
    await query(
      `INSERT INTO calendar_events (id, trip_id, date, start_time, type, title, lines_json, position)
       VALUES ($1, $2, $3, $4::time, 'activity', 'Reminder Test Event', $5::jsonb, 0)`,
      [eventId, tripId, eventDate, eventTime, JSON.stringify([{ key: "", fallback: `${eventTime} • test` }])],
    );

    const first24 = await dispatchDueTripReminders({
      now: new Date("2026-08-15T10:00:00.000Z"),
      sendEmails: false,
      graceMinutes: 2,
      timeZone: "Europe/Minsk",
    });
    assert(first24.created === 1, `expected one 24h reminder, got ${first24.created}`);

    const duplicate24 = await dispatchDueTripReminders({
      now: new Date("2026-08-15T10:00:30.000Z"),
      sendEmails: false,
      graceMinutes: 2,
      timeZone: "Europe/Minsk",
    });
    assert(duplicate24.created === 0, "24h reminder was duplicated");

    const first1 = await dispatchDueTripReminders({
      now: new Date("2026-08-16T09:00:00.000Z"),
      sendEmails: false,
      graceMinutes: 2,
      timeZone: "Europe/Minsk",
    });
    assert(first1.created === 1, `expected one 1h reminder, got ${first1.created}`);

    const count = await queryOne<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM user_notifications
       WHERE user_id = $1 AND calendar_event_id = $2`,
      [userId, eventId],
    );
    assert(Number(count?.count ?? 0) === 2, "expected exactly two persisted reminders");

    const offsets = await query<{ reminder_offset_minutes: number }>(
      `SELECT reminder_offset_minutes
       FROM user_notifications
       WHERE user_id = $1 AND calendar_event_id = $2
       ORDER BY reminder_offset_minutes DESC`,
      [userId, eventId],
    );
    assert(offsets.map((row) => row.reminder_offset_minutes).join(",") === "1440,60", "wrong reminder offsets persisted");

    await query(
      `UPDATE users
       SET notifications_json = notifications_json || '{"tripReminders": false}'::jsonb
       WHERE id = $1`,
      [userId],
    );
    await query(
      `UPDATE calendar_events SET date = '2026-08-17', start_time = '13:00'::time WHERE id = $1`,
      [eventId],
    );
    const disabled = await dispatchDueTripReminders({
      now: new Date("2026-08-16T10:00:00.000Z"),
      sendEmails: false,
      graceMinutes: 2,
      timeZone: "Europe/Minsk",
    });
    assert(disabled.created === 0, "tripReminders=false was ignored");

    // An unchanged event written again under a new id is the same reminder, and its letter waits.
    await query(
      `UPDATE users SET notifications_json = '{"tripReminders": true, "email": true}'::jsonb WHERE id = $1`,
      [userId],
    );
    const at = (time: string) => ({ now: new Date(`2026-08-${time}:00.000Z`), timeZone: "Europe/Minsk" });
    const totals = (result: { created: number; emailsSent: number; emailFailures: number }) =>
      [result.created, result.emailsSent, result.emailFailures].join(",");
    const expectTotals = async (time: string, expected: string, message: string) => {
      const actual = totals(await dispatchDueTripReminders(at(time)));
      assert(actual === expected, `${message}: expected ${expected}, got ${actual}`);
    };

    mailbox.accepts = async () => false;
    await expectTotals("16T10:00", "1,0,1", "the reminder stays in the app when its letter does not leave");
    await query("DELETE FROM calendar_events WHERE id = $1", [eventId]);
    await query(
      `INSERT INTO calendar_events (id, trip_id, date, start_time, type, title, lines_json, position)
       VALUES ($1, $2, '2026-08-17', '13:00'::time, 'activity', 'Reminder Test Event', '[]'::jsonb, 0)`,
      [`${eventId}-again`, tripId],
    );
    await expectTotals("16T10:01", "0,0,0", "no second reminder and no hurried repeat");
    await expectTotals("16T10:03", "0,0,1", "the letter is tried again");
    mailbox.accepts = async () => true;
    await expectTotals("16T10:05", "0,0,0", "the delay grows");
    await expectTotals("16T10:20", "0,1,0", "the letter leaves as soon as the mail server is back");
    await expectTotals("16T12:00", "0,0,0", "a letter leaves once");
    assert(mailbox.letters.length === 1 && mailbox.letters[0]!.to === email, "one letter for the day before");
    assert(!mailbox.letters[0]!.text.includes("Через 24 часа"), "a late letter does not say how much time is left");
    assert(mailbox.letters[0]!.text.includes("Reminder Test Event") && mailbox.letters[0]!.text.includes(`https://trips.example.test/ru/dashboard/trip/${tripId}/calendar`), "late letter text");

    // A letter that is still waiting is not sent for an event that moved or for a person who said no.
    mailbox.accepts = async () => false;
    await expectTotals("17T09:00", "1,0,1", "the reminder an hour before");
    mailbox.accepts = async () => true;
    await query("UPDATE calendar_events SET start_time = '20:00'::time WHERE trip_id = $1", [tripId]);
    await expectTotals("17T09:10", "0,0,0", "the event moved");
    await query("UPDATE calendar_events SET date = '2026-08-18' WHERE trip_id = $1", [tripId]);
    mailbox.accepts = async () => false;
    await expectTotals("17T17:00", "1,0,1", "the new time has its own reminder");
    mailbox.accepts = async () => true;
    await query(`UPDATE users SET notifications_json = '{"tripReminders": true, "email": false}'::jsonb WHERE id = $1`, [userId]);
    await expectTotals("17T17:30", "0,0,0", "letters are switched off");
    await query(`UPDATE users SET notifications_json = '{"tripReminders": true, "email": true}'::jsonb WHERE id = $1`, [userId]);
    await expectTotals("17T18:00", "0,0,0", "a dropped letter does not come back");

    // While one letter hangs, the reminders of everybody are already in the app.
    let release = () => {};
    const hanging = new Promise<void>((resolve) => { release = resolve; });
    mailbox.accepts = async () => { await hanging; return true; };
    await query(
      `INSERT INTO calendar_events (id, trip_id, date, start_time, type, title, lines_json, position)
       SELECT $1 || n, $2, '2026-08-20', '13:00'::time, 'activity', 'Event ' || n, '[]'::jsonb, n FROM generate_series(1, 12) AS n`,
      [`${eventId}-many-`, tripId],
    );
    const pass = dispatchDueTripReminders(at("19T10:00"));
    const inApp = async () => Number((await queryOne<{ count: string }>(
      "SELECT count(*)::text AS count FROM user_notifications WHERE user_id = $1 AND event_at = '2026-08-20T10:00:00Z'", [userId]))!.count);
    for (let attempt = 0; attempt < 50 && await inApp() < 12; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert(await inApp() === 12, "a slow mail server holds back the reminders in the app");
    release();
    assert(totals(await pass) === "12,12,0", "all letters leave afterwards");

    // A reminder the person deleted stays deleted, and its letter does not leave any more.
    const center = async (method: string, path = "") => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/notifications${path}`, {
        method,
        headers: { authorization: `Bearer ${signAccess({ sub: userId, email, name: "Reminder Test" })}` },
      });
      const body = response.status === 204 ? null : await response.json();
      return { status: response.status, body: body as { items: { id: string; eventAt: string }[]; count: number } };
    };
    const listed = async () => (await center("GET")).body.items.filter((item) => new Date(item.eventAt).getTime() === soon.getTime());
    await query("DELETE FROM user_notifications WHERE user_id = $1", [userId]);
    await query("DELETE FROM calendar_events WHERE trip_id = $1", [tripId]);
    const soon = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 55 * 60_000);
    await query(
      `INSERT INTO calendar_events (id, trip_id, date, start_time, type, title, lines_json, position)
       SELECT $1, $2, local.at::date, local.at::time, 'activity', 'Reminder Test Event', '[]'::jsonb, 0
       FROM (SELECT timezone('Europe/Minsk', $3::timestamptz) AS at) AS local`,
      [`${eventId}-deleted`, tripId, soon.toISOString()],
    );
    mailbox.accepts = async () => false;
    const now = { timeZone: "Europe/Minsk" };
    assert(totals(await dispatchDueTripReminders(now)) === "1,0,1", "the reminder an hour before is not there");
    const [reminder] = await listed();
    assert(reminder, "the reminder is missing in the list");
    assert((await center("DELETE", `/${reminder.id}`)).status === 204, "the reminder was not deleted");
    mailbox.accepts = async () => true;
    const later = await dispatchDueTripReminders({ ...now, now: new Date(Date.now() + 3 * 60_000) });
    assert(totals(later) === "0,0,0", `a deleted reminder came back: ${totals(later)}`);
    assert((await listed()).length === 0, "a deleted reminder is still listed");
    assert((await center("GET", "/unread-count")).body.count === 0, "a deleted reminder still counts as unread");
    assert((await center("DELETE", `/${reminder.id}`)).status === 404, "a deleted reminder is found again");

    console.log("PASS 24-hour reminder created once");
    console.log("PASS 1-hour reminder created once");
    console.log("PASS duplicate scheduler runs are idempotent");
    console.log("PASS reminders persist in user_notifications");
    console.log("PASS tripReminders=false suppresses delivery");
    console.log("PASS an event written again does not repeat its reminder");
    console.log("PASS a letter that did not leave is tried again until the event");
    console.log("PASS a slow mail server does not hold back the reminders in the app");
    console.log("PASS a deleted reminder does not come back");
    console.log("9/9 trip reminder integration checks passed");
  } finally {
    server.closeAllConnections();
    server.close();
    await query("DELETE FROM user_notifications WHERE user_id = $1", [userId]).catch(() => undefined);
    await query("DELETE FROM calendar_events WHERE trip_id = $1", [tripId]).catch(() => undefined);
    await query("DELETE FROM trips WHERE id = $1", [tripId]).catch(() => undefined);
    await query("DELETE FROM users WHERE id = $1", [userId]).catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
