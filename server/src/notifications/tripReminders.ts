import { query } from "../db.js";
import { uuid } from "../lib/ids.js";
import { sendMail } from "../lib/email.js";
import { publicFrontendUrl } from "../lib/publicUrl.js";

const DEFAULT_TIMEZONE = "Europe/Minsk";
const POLL_INTERVAL_MS = 60_000;
const DELIVERY_GRACE_MINUTES = 15;
const REMINDER_OFFSETS = [1440, 60] as const;
/** Letters that wait for the mail server at the same time. */
const PARALLEL_LETTERS = 5;
/** Minutes until a letter that did not leave is tried again; the last value repeats. */
const RETRY_MINUTES = [2, 5, 15, 30, 60];

export type ReminderOffsetMinutes = (typeof REMINDER_OFFSETS)[number];

type ReminderLocale = "ru" | "en" | "be" | "zh";

type DueReminderRow = {
  event_id: string;
  trip_id: string;
  event_title: string;
  trip_name: string;
  event_at: Date | string;
  offset_minutes: ReminderOffsetMinutes;
  user_id: string;
  profile_json: unknown;
  notifications_json: unknown;
};

type DueLetterRow = {
  id: string;
  trip_id: string;
  event_at: Date | string;
  offset_minutes: ReminderOffsetMinutes;
  /** Null when the event was moved or removed, or the person has left the trip. */
  event_title: string | null;
  trip_name: string | null;
  user_email: string | null;
  profile_json: unknown;
  notifications_json: unknown;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function reminderLocale(profileJson: unknown): ReminderLocale {
  const raw = String(asRecord(profileJson).language ?? "ru").toLowerCase();
  if (raw.startsWith("en")) return "en";
  if (raw.startsWith("be")) return "be";
  if (raw.startsWith("zh")) return "zh";
  return "ru";
}

function reminderEnabled(notificationsJson: unknown): boolean {
  return asRecord(notificationsJson).tripReminders !== false;
}

function emailEnabled(notificationsJson: unknown): boolean {
  return asRecord(notificationsJson).email !== false;
}

function formatEventDate(eventAt: Date, locale: ReminderLocale, timeZone: string): string {
  const localeName = locale === "be" ? "be-BY" : locale === "zh" ? "zh-CN" : locale === "en" ? "en-GB" : "ru-RU";
  return new Intl.DateTimeFormat(localeName, {
    timeZone,
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(eventAt);
}

export function buildReminderCopy(input: {
  locale: ReminderLocale;
  offsetMinutes: ReminderOffsetMinutes;
  eventTitle: string;
  tripName: string;
  eventAt: Date;
  timeZone?: string;
  /** Sent later than planned: how much time is left is no longer true. */
  late?: boolean;
}) {
  const { locale, offsetMinutes, eventTitle, tripName, eventAt } = input;
  const timeZone = input.timeZone ?? DEFAULT_TIMEZONE;
  const when = formatEventDate(eventAt, locale, timeZone);

  const byLocale: Record<ReminderLocale, { title: string; prefix24: string; prefix1: string; trip: string; open: string }> = {
    ru: {
      title: "Напоминание о поездке",
      prefix24: "Через 24 часа",
      prefix1: "Через 1 час",
      trip: "поездка",
      open: "Откройте календарь поездки, чтобы проверить план.",
    },
    en: {
      title: "Trip reminder",
      prefix24: "In 24 hours",
      prefix1: "In 1 hour",
      trip: "trip",
      open: "Open the trip calendar to review the plan.",
    },
    be: {
      title: "Напамін пра паездку",
      prefix24: "Праз 24 гадзіны",
      prefix1: "Праз 1 гадзіну",
      trip: "паездка",
      open: "Адкрыйце каляндар паездкі, каб праверыць план.",
    },
    zh: {
      title: "行程提醒",
      prefix24: "24 小时后",
      prefix1: "1 小时后",
      trip: "行程",
      open: "打开行程日历查看计划。",
    },
  };

  const copy = byLocale[locale];
  const prefix = offsetMinutes === 1440 ? copy.prefix24 : copy.prefix1;
  const message = locale === "zh"
    ? `${input.late ? "" : `${prefix}：`}${eventTitle}（${tripName}）。${when}。${copy.open}`
    : `${input.late ? "" : `${prefix}: `}«${eventTitle}» — ${copy.trip} «${tripName}». ${when}. ${copy.open}`;

  return { title: copy.title, message };
}

type ReminderOptions = {
  now?: Date;
  sendEmails?: boolean;
  graceMinutes?: number;
  timeZone?: string;
};

function reminderSettings(options: ReminderOptions) {
  return {
    now: options.now ?? new Date(),
    sendEmails: options.sendEmails ?? true,
    graceMinutes: Math.max(1, options.graceMinutes ?? DELIVERY_GRACE_MINUTES),
    timeZone: options.timeZone ?? (process.env.TRIP_REMINDER_TIMEZONE?.trim() || DEFAULT_TIMEZONE),
  };
}

/** Writes the reminders inside the app and marks the ones that also need a letter. */
async function createDueReminders(options: ReminderOptions): Promise<number> {
  const { now, sendEmails, graceMinutes, timeZone } = reminderSettings(options);

  const rows = await query<DueReminderRow>(
    `WITH event_times AS (
       SELECT ce.id::text AS event_id,
              ce.trip_id::text AS trip_id,
              ce.title AS event_title,
              t.name AS trip_name,
              timezone($1, ce.date + ce.start_time) AS event_at
       FROM calendar_events ce
       JOIN trips t ON t.id::text = ce.trip_id::text
       WHERE ce.start_time IS NOT NULL
         AND COALESCE(t.group_status, 'active') = 'active'
     ), recipients AS (
       SELECT t.id::text AS trip_id, t.owner_id::text AS user_id
       FROM trips t
       UNION
       SELECT tm.trip_id::text AS trip_id, tm.user_id::text AS user_id
       FROM trip_members tm
     )
     SELECT et.event_id,
            et.trip_id,
            et.event_title,
            et.trip_name,
            et.event_at,
            offsets.offset_minutes,
            u.id::text AS user_id,
            u.profile_json,
            u.notifications_json
     FROM event_times et
     JOIN recipients r ON r.trip_id = et.trip_id
     JOIN users u ON u.id::text = r.user_id
     CROSS JOIN (VALUES (1440), (60)) AS offsets(offset_minutes)
     WHERE u.deleted_at IS NULL
       AND et.event_at > $2::timestamptz
       AND et.event_at - (offsets.offset_minutes * interval '1 minute') <= $2::timestamptz
       AND et.event_at - (offsets.offset_minutes * interval '1 minute') > $2::timestamptz - ($3::int * interval '1 minute')
     ORDER BY et.event_at ASC, offsets.offset_minutes DESC`,
    [timeZone, now.toISOString(), graceMinutes],
  );

  let created = 0;
  for (const row of rows) {
    if (!reminderEnabled(row.notifications_json)) continue;

    const eventAt = row.event_at instanceof Date ? row.event_at : new Date(row.event_at);
    if (Number.isNaN(eventAt.getTime())) continue;

    const copy = buildReminderCopy({
      locale: reminderLocale(row.profile_json),
      offsetMinutes: row.offset_minutes,
      eventTitle: row.event_title,
      tripName: row.trip_name,
      eventAt,
      timeZone,
    });

    // An event that was written again has a new id, but for the person it is the same reminder.
    const inserted = await query<{ id: string }>(
      `INSERT INTO user_notifications (
         id, user_id, trip_id, calendar_event_id, event_at,
         reminder_offset_minutes, type, title, message, action_url, created_at, email_next_attempt_at
       )
       SELECT $1::text, $2::text, $3::text, $4::text, $5::timestamptz, $6::int, 'reminder', $7::text, $8::text, $9::text, now(), $10::timestamptz
       WHERE NOT EXISTS (
         SELECT 1 FROM user_notifications
         WHERE user_id = $2::text AND trip_id = $3::text AND type = 'reminder'
           AND event_at = $5::timestamptz AND reminder_offset_minutes = $6::int AND message = $8::text
       )
       ON CONFLICT (user_id, calendar_event_id, reminder_offset_minutes, event_at)
       WHERE calendar_event_id IS NOT NULL
         AND reminder_offset_minutes IS NOT NULL
         AND event_at IS NOT NULL
       DO NOTHING
       RETURNING id`,
      [
        uuid(),
        row.user_id,
        row.trip_id,
        row.event_id,
        eventAt.toISOString(),
        row.offset_minutes,
        copy.title,
        copy.message,
        `/dashboard/trip/${row.trip_id}/calendar`,
        sendEmails && emailEnabled(row.notifications_json) ? now.toISOString() : null,
      ],
    );
    created += inserted.length;
  }
  return created;
}

/**
 * Takes the letters that are due and plans their next attempt at once, so that neither a second
 * worker nor a crash in the middle repeats them immediately.
 */
async function claimDueLetters(now: Date, timeZone: string): Promise<DueLetterRow[]> {
  return query<DueLetterRow>(
    `WITH due AS (
       SELECT id FROM user_notifications
       WHERE email_next_attempt_at <= $1::timestamptz
       ORDER BY email_next_attempt_at
       LIMIT ${PARALLEL_LETTERS}
       FOR UPDATE SKIP LOCKED
     ), claimed AS (
       UPDATE user_notifications n
       SET email_attempts = n.email_attempts + 1,
           email_next_attempt_at = $1::timestamptz
             + ($2::int[])[LEAST(n.email_attempts + 1, ${RETRY_MINUTES.length})] * interval '1 minute'
       FROM due WHERE n.id = due.id
       RETURNING n.id, n.user_id, n.trip_id, n.calendar_event_id, n.event_at, n.reminder_offset_minutes, n.message
     )
     SELECT claimed.id, claimed.trip_id, claimed.event_at,
            claimed.reminder_offset_minutes AS offset_minutes,
            event.title AS event_title, trip.name AS trip_name,
            u.email AS user_email, u.profile_json, u.notifications_json
     FROM claimed
     LEFT JOIN users u ON u.id::text = claimed.user_id AND u.deleted_at IS NULL
     LEFT JOIN trips trip ON trip.id::text = claimed.trip_id
       AND COALESCE(trip.group_status, 'active') = 'active'
       AND (trip.owner_id::text = claimed.user_id OR EXISTS (
         SELECT 1 FROM trip_members tm WHERE tm.trip_id::text = claimed.trip_id AND tm.user_id::text = claimed.user_id
       ))
     LEFT JOIN LATERAL (
       SELECT ce.title FROM calendar_events ce
       WHERE ce.trip_id::text = claimed.trip_id AND timezone($3, ce.date + ce.start_time) = claimed.event_at
         AND (ce.id::text = claimed.calendar_event_id OR position(ce.title IN claimed.message) > 0)
       ORDER BY (ce.id::text = claimed.calendar_event_id) DESC
       LIMIT 1
     ) event ON true`,
    [now.toISOString(), RETRY_MINUTES, timeZone],
  );
}

/** Sends the letters of reminders that are due, also the ones that did not leave before. */
async function sendDueLetters(options: ReminderOptions): Promise<{ emailsSent: number; emailFailures: number }> {
  const { now, graceMinutes, timeZone } = reminderSettings(options);
  const publicOrigin = publicFrontendUrl();
  const result = { emailsSent: 0, emailFailures: 0 };

  const deliver = async (row: DueLetterRow) => {
    const eventAt = new Date(row.event_at);
    const minutesLeft = (eventAt.getTime() - now.getTime()) / 60_000;
    // The letter of the day before gives way to the one an hour before.
    const isTimely = minutesLeft > (row.offset_minutes === 1440 ? 60 : 0);
    const isWanted = row.user_email && reminderEnabled(row.notifications_json) && emailEnabled(row.notifications_json);
    if (!isTimely || !isWanted || row.event_title === null || row.trip_name === null) {
      await query("UPDATE user_notifications SET email_next_attempt_at = NULL WHERE id = $1", [row.id]);
      return;
    }

    const locale = reminderLocale(row.profile_json);
    const copy = buildReminderCopy({
      locale,
      offsetMinutes: row.offset_minutes,
      eventTitle: row.event_title,
      tripName: row.trip_name,
      eventAt,
      timeZone,
      late: minutesLeft <= row.offset_minutes - graceMinutes,
    });
    const delivered = await sendMail({
      to: row.user_email!,
      subject: copy.title,
      text: `${copy.message}\n\n${publicOrigin}/${locale}/dashboard/trip/${row.trip_id}/calendar`,
    });
    if (delivered) {
      result.emailsSent += 1;
      await query(
        "UPDATE user_notifications SET email_sent_at = now(), email_error = NULL, email_next_attempt_at = NULL WHERE id = $1",
        [row.id],
      );
    } else {
      result.emailFailures += 1;
      await query("UPDATE user_notifications SET email_error = $2 WHERE id = $1", [row.id, "Email delivery failed"]);
    }
  };

  for (;;) {
    const letters = await claimDueLetters(now, timeZone);
    if (letters.length === 0) return result;
    const settled = await Promise.allSettled(letters.map(deliver));
    const failed = settled.find((item) => item.status === "rejected");
    if (failed) throw failed.reason;
  }
}

export async function dispatchDueTripReminders(
  options: ReminderOptions = {},
): Promise<{ created: number; emailsSent: number; emailFailures: number }> {
  const created = await createDueReminders(options);
  const letters = options.sendEmails === false ? { emailsSent: 0, emailFailures: 0 } : await sendDueLetters(options);
  return { created, ...letters };
}

export function startTripReminderScheduler(): () => void {
  if (process.env.TRIP_REMINDERS_ENABLED === "false") {
    console.log("[reminders] disabled via TRIP_REMINDERS_ENABLED=false");
    return () => undefined;
  }
  if (process.env.APP_ENV === "qa" && process.env.QA_DISABLE_EXTERNAL_STARTUP_TASKS === "true") {
    console.log("[reminders] disabled in isolated QA startup");
    return () => undefined;
  }

  /** A pass that is still running is not started again. */
  const single = (task: () => Promise<void>) => {
    let running = false;
    return async () => {
      if (running) return;
      running = true;
      try {
        await task();
      } catch (error) {
        console.warn("[reminders] dispatch failed:", error instanceof Error ? error.message : error);
      } finally {
        running = false;
      }
    };
  };
  const create = single(async () => {
    const created = await createDueReminders({});
    if (created > 0) console.log(`[reminders] created=${created}`);
  });
  // Letters have a pass of their own: a slow mail server must not hold back the reminders in the app.
  const send = single(async () => {
    const { emailsSent, emailFailures } = await sendDueLetters({});
    if (emailsSent + emailFailures > 0) console.log(`[reminders] emails=${emailsSent} emailFailures=${emailFailures}`);
  });
  const run = async () => {
    await create();
    await send();
  };

  void run();
  const timer = setInterval(() => void run(), POLL_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
