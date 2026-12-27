import { Router } from "express";
import { z } from "zod";
import { lockTrip, query, withTransaction } from "../../db.js";
import type { AuthedRequest } from "../../auth/middleware.js";
import { assertTripMember, authorizeTrip } from "../access.js";
import { touchTrip } from "../onboarding.js";
import { safeJSON } from "../mapper.js";
import { hub } from "../../ws/hub.js";
import { uuid } from "../../lib/ids.js";
import { toDateKey } from "../../lib/dates.js";
import { syncRouteFromCalendar } from "../routeFromCalendar.js";
import { catalogPhotoPublicPath } from "../../catalog/photos.js";
import { ensureCalendarMatchesRoute } from "../calendarFromRoute.js";
import { existingBookingIds } from "../bookingLinks.js";
import { CALENDAR_EVENT_TYPES } from "../calendarEventTypes.js";
import { ensureTripTravelDatesInTx, loadTripTravelDates } from "../../lib/tripTravelDates.js";
import { strictIsoDate } from "../../lib/strictTripDates.js";

export const calendarRouter = Router({ mergeParams: true });

calendarRouter.get("/", async (req: AuthedRequest, res) => {
  const tripId = req.params.tripId!;
  const access = await authorizeTrip(tripId, req.user!.sub, "calendar:read");
  if (!access.ok) return res.status(access.status).json({ error: access.error, code: access.code });

  const from = typeof req.query.from === "string" ? req.query.from : null;
  const to = typeof req.query.to === "string" ? req.query.to : null;

  // Route saves normally rebuild the calendar transactionally. Repair only a
  // detected route/calendar count mismatch here so legacy or interrupted saves
  // cannot leave Route Plan and Calendar out of sync. This never mutates route data.
  await ensureCalendarMatchesRoute(tripId);

  let eventsQuery = `SELECT * FROM calendar_events WHERE trip_id = $1`;
  const params: unknown[] = [tripId];
  if (from && to) {
    eventsQuery += ` AND date >= $2 AND date <= $3`;
    params.push(from, to);
  }
  // `position` counts through the trip or inside a day, depending on who wrote the row: it only breaks ties.
  eventsQuery += ` ORDER BY date ASC, start_time ASC NULLS LAST, position ASC`;

  let events = await query<{
    id: string;
    date: string;
    type: string;
    title_key: string | null;
    title: string;
    tag_key: string | null;
    tag: string | null;
    lines_json: unknown;
    image: string | null;
    booking_id: string | null;
    start_time: string | null;
  }>(eventsQuery, params);

  events = events.filter((event) => /^\d{4}-\d{2}-\d{2}$/.test(toDateKey(event.date)));

  // Existing calendars may predate stored-photo propagation. Enrich route-stop
  // events at read time so canonical catalog photos appear immediately without
  // requiring users to rebuild the trip first.
  const routeStopPhotos = await query<{
    stop_id: string;
    place_id: string | null;
    image: string | null;
    stop_type: string;
    requires_user_choice: boolean;
    has_stored_photo: boolean;
  }>(
    `SELECT rs.id AS stop_id, rs.place_id, rs.image, rs.stop_type, rs.requires_user_choice,
            (lcp.catalog_id IS NOT NULL) AS has_stored_photo
     FROM route_stops rs
     LEFT JOIN location_catalog_photos lcp ON lcp.catalog_id = rs.place_id
     WHERE rs.trip_id = $1`,
    [tripId]
  );
  const routeStopImageByEventId = new Map(
    routeStopPhotos.map((stop) => [
      `cal-stop-${tripId}-${stop.stop_id}`,
      (stop.place_id && stop.has_stored_photo ? catalogPhotoPublicPath(stop.place_id) : null) ||
        stop.image?.trim() ||
        undefined,
    ])
  );

  // Keep legacy/synthetic rows invisible without rewriting the calendar on GET.
  const validRouteEventIds = new Set(
    routeStopPhotos
      .filter((stop) => stop.stop_type !== "free-day" && !stop.requires_user_choice)
      .map((stop) => `cal-stop-${tripId}-${stop.stop_id}`)
  );
  const hiddenEventIds = new Set(
    routeStopPhotos
      .filter((stop) => stop.stop_type === "free-day" || stop.requires_user_choice)
      .map((stop) => `cal-stop-${tripId}-${stop.stop_id}`)
  );

  const meta = await query<{
    date: string;
    is_highlighted: boolean;
    empty_state: string | null;
    alesya_hint_json: unknown;
  }>("SELECT date, is_highlighted, empty_state, alesya_hint_json FROM calendar_day_meta WHERE trip_id = $1", [
    tripId,
  ]);

  const dayMap = new Map<string, {
    date: string;
    is_highlighted?: boolean;
    empty_state?: string;
    events: unknown[];
    alesya_hint?: unknown;
  }>();

  for (const m of meta) {
    const dateKey = toDateKey(m.date);
    dayMap.set(dateKey, {
      date: dateKey,
      is_highlighted: m.is_highlighted,
      empty_state: m.empty_state ?? undefined,
      events: [],
      alesya_hint: safeJSON(m.alesya_hint_json, undefined),
    });
  }

  for (const e of events) {
    if (
      hiddenEventIds.has(e.id) ||
      e.id.startsWith("cal-leg-") ||
      e.id.startsWith("local-route-") ||
      (e.id.startsWith("cal-stop-") && !validRouteEventIds.has(e.id)) ||
      e.type === "note"
    ) continue;
    const dateKey = toDateKey(e.date);
    if (!dayMap.has(dateKey)) {
      dayMap.set(dateKey, { date: dateKey, events: [] });
    }
    dayMap.get(dateKey)!.events.push({
      id: e.id,
      type: e.type,
      date: dateKey,
      title_key: e.title_key,
      title: e.title,
      tag_key: e.tag_key,
      tag: e.tag,
      lines: safeJSON(e.lines_json, []),
      image: routeStopImageByEventId.get(e.id) ?? e.image ?? undefined,
      booking_id: e.booking_id,
      time: e.start_time ? String(e.start_time).slice(0, 5) : undefined,
    });
  }

  res.json({
    days: Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
  });
});

const eventTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const eventSchema = z.object({
  id: z.string().optional(),
  date: z.string().refine(strictIsoDate),
  type: z.enum(CALENDAR_EVENT_TYPES),
  title: z.string().trim().min(1).max(200),
  title_key: z.string().optional(),
  tag: z.string().optional(),
  tag_key: z.string().optional(),
  lines: z.array(z.any()).optional(),
  image: z.string().optional(),
  booking_id: z.string().optional().nullable(),
  time: eventTime.optional(),
  position: z.number().int().min(0).max(500).optional(),
});

const batchSchema = z.object({
  events: z
    .array(
      eventSchema.extend({
        // Where the event stood when the visitor opened the calendar.
        previous_date: z.string().refine(strictIsoDate).optional(),
        previous_time: eventTime.nullable().optional(),
      })
    )
    .min(1)
    .max(200),
  // IDs of the changed days in display order. It settles events that start at the same time.
  order: z.array(z.string()).max(500).optional(),
});

/** Events the server builds from the route and bookings. A client may change them, never create them. */
const GENERATED_EVENT_ID = /^(?:cal-stop-|cal-leg-|cal-booking-|local-route-)/;

const STALE_CALENDAR = { error: "The calendar has changed since it was loaded", code: "CALENDAR_STALE" };

/** Prevent user-added events from silently expanding the committed travel window. */
async function eventDatesWithinTrip(tripId: string, dates: string[]): Promise<boolean> {
  return withTransaction(async (client) => {
    const window = await loadTripTravelDates(client, tripId);
    if (!window) return true;
    if (dates.some((date) => date < window.startDate || date > window.endDate)) return false;
    // A trip without chosen dates keeps the ones its first content was put on.
    await ensureTripTravelDatesInTx(client, tripId);
    return true;
  });
}

calendarRouter.put("/events", async (req: AuthedRequest, res) => {
  const tripId = req.params.tripId!;
  const access = await assertTripMember(tripId, req.user!.sub, "calendar:write");
  if (!access) return res.status(404).json({ error: "Trip not found" });

  const parsed = eventSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });

  if (!(await eventDatesWithinTrip(tripId, [parsed.data.date]))) {
    return res.status(409).json({ error: "Event is outside trip dates", code: "CALENDAR_DATE_OUT_OF_RANGE" });
  }
  const id = parsed.data.id ?? uuid();
  if (GENERATED_EVENT_ID.test(id) && !(await query("SELECT 1 FROM calendar_events WHERE id = $1", [id])).length) {
    return res.status(409).json(STALE_CALENDAR);
  }
  const bookingIds = await existingBookingIds(tripId, [parsed.data.booking_id]);
  const saved = await query<{ id: string }>(
    `INSERT INTO calendar_events (id, trip_id, date, type, title_key, title, tag_key, tag, lines_json, image, booking_id, start_time, position)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12::time, $13)
     ON CONFLICT (id) DO UPDATE SET
       date = EXCLUDED.date,
       type = EXCLUDED.type,
       title_key = EXCLUDED.title_key,
       title = EXCLUDED.title,
       tag_key = EXCLUDED.tag_key,
       tag = EXCLUDED.tag,
       lines_json = EXCLUDED.lines_json,
       image = EXCLUDED.image,
       booking_id = EXCLUDED.booking_id,
       start_time = EXCLUDED.start_time,
       position = EXCLUDED.position
     WHERE calendar_events.trip_id = EXCLUDED.trip_id
     RETURNING id`,
    [
      id,
      tripId,
      parsed.data.date,
      parsed.data.type,
      parsed.data.title_key ?? null,
      parsed.data.title,
      parsed.data.tag_key ?? null,
      parsed.data.tag ?? null,
      JSON.stringify(parsed.data.lines ?? []),
      parsed.data.image ?? null,
      parsed.data.booking_id && bookingIds.has(parsed.data.booking_id) ? parsed.data.booking_id : null,
      parsed.data.time ?? null,
      parsed.data.position ?? 0,
    ]
  );
  if (saved.length !== 1) return res.status(409).json({ error: "Event belongs to another trip", code: "CALENDAR_EVENT_ID_CONFLICT" });

  await touchTrip(tripId);
  hub.broadcast(tripId, { type: "calendar_updated" });
  res.json({ id });
});

calendarRouter.put("/events/batch", async (req: AuthedRequest, res) => {
  const tripId = req.params.tripId!;
  const access = await assertTripMember(tripId, req.user!.sub, "calendar:write");
  if (!access) return res.status(404).json({ error: "Trip not found" });

  const parsed = batchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });

  if (!(await eventDatesWithinTrip(tripId, parsed.data.events.map((event) => event.date)))) {
    return res.status(409).json({ error: "Events are outside trip dates", code: "CALENDAR_DATE_OUT_OF_RANGE" });
  }
  // Duplicated IDs and foreign-trip IDs must not partially update the batch.
  const requestedIds = parsed.data.events.map((event) => event.id).filter((id): id is string => Boolean(id));
  if (new Set(requestedIds).size !== requestedIds.length) {
    return res.status(400).json({ error: "Duplicate event IDs", code: "CALENDAR_DUPLICATE_IDS" });
  }
  const bookingIds = await existingBookingIds(tripId, parsed.data.events.map((event) => event.booking_id));
  const values: unknown[] = [];
  const tuples = parsed.data.events.map((event, index) => {
    const offset = index * 13;
    values.push(
      event.id ?? uuid(),
      tripId,
      event.date,
      event.type,
      event.title_key ?? null,
      event.title,
      event.tag_key ?? null,
      event.tag ?? null,
      JSON.stringify(event.lines ?? []),
      event.image ?? null,
      event.booking_id && bookingIds.has(event.booking_id) ? event.booking_id : null,
      event.time ?? null,
      event.position ?? 0,
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}::jsonb, $${offset + 10}, $${offset + 11}, $${offset + 12}::time, $${offset + 13})`;
  });

  const conflict = await withTransaction(async (client) => {
    await lockTrip(client, tripId);
    // Lock any existing rows, then block cross-trip conflicts before any upsert.
    if (requestedIds.length > 0) {
      const existing = await client.query<{ id: string; trip_id: string; date: string; time: string | null }>(
        `SELECT id, trip_id, date::text AS date, to_char(start_time, 'HH24:MI') AS time
         FROM calendar_events WHERE id = ANY($1::text[]) FOR UPDATE`,
        [requestedIds]
      );
      // In PostgreSQL a conflicting row can be skipped by ON CONFLICT WHERE.
      // Pre-checking conflicts in a transaction prevents any partial writes.
      if (existing.rows.some((event) => event.trip_id !== tripId)) {
        return { error: "Event belongs to another trip", code: "CALENDAR_EVENT_ID_CONFLICT" };
      }
      // A page opened earlier must not bring back a deleted event or undo somebody else's move.
      const current = new Map(existing.rows.map((event) => [event.id, event]));
      const stale = parsed.data.events.some((event) => {
        if (!event.id) return false;
        const row = current.get(event.id);
        return (
          !row ||
          (event.previous_date !== undefined && event.previous_date !== row.date) ||
          (event.previous_time !== undefined && event.previous_time !== row.time)
        );
      });
      if (stale) return STALE_CALENDAR;
    }
    const result = await client.query<{ id: string }>(
    `INSERT INTO calendar_events (
       id, trip_id, date, type, title_key, title, tag_key, tag, lines_json, image, booking_id, start_time, position
     )
     VALUES ${tuples.join(", ")}
     ON CONFLICT (id) DO UPDATE SET
       date = EXCLUDED.date,
       type = EXCLUDED.type,
       title_key = EXCLUDED.title_key,
       title = EXCLUDED.title,
       tag_key = EXCLUDED.tag_key,
       tag = EXCLUDED.tag,
       lines_json = EXCLUDED.lines_json,
       image = EXCLUDED.image,
       booking_id = EXCLUDED.booking_id,
       start_time = EXCLUDED.start_time,
       position = EXCLUDED.position
     WHERE calendar_events.trip_id = EXCLUDED.trip_id
     RETURNING id`,
    values,
    );
    if (result.rows.length !== parsed.data.events.length) throw new Error("Calendar event upsert failed");
    if (parsed.data.order?.length) {
      await client.query(
        `UPDATE calendar_events AS event
         SET position = shown.place - 1
         FROM unnest($1::text[]) WITH ORDINALITY AS shown(id, place)
         WHERE event.id = shown.id AND event.trip_id = $2`,
        [parsed.data.order, tripId]
      );
    }
    return null;
  });
  if (conflict) return res.status(409).json(conflict);

  await touchTrip(tripId);
  hub.broadcast(tripId, { type: "calendar_updated" });
  res.json({ updated: parsed.data.events.length });
});

calendarRouter.post("/sync-route", async (req: AuthedRequest, res) => {
  const tripId = req.params.tripId!;
  const access = await assertTripMember(tripId, req.user!.sub, "calendar:write");
  if (!access) return res.status(404).json({ error: "Trip not found" });

  const updated = await syncRouteFromCalendar(tripId, req.user!.sub);
  res.json({ synced: updated });
});

calendarRouter.delete("/events/:eventId", async (req: AuthedRequest, res) => {
  const tripId = req.params.tripId!;
  const access = await assertTripMember(tripId, req.user!.sub, "calendar:write");
  if (!access) return res.status(404).json({ error: "Trip not found" });

  await query("DELETE FROM calendar_events WHERE id = $1 AND trip_id = $2", [
    req.params.eventId,
    tripId,
  ]);
  await touchTrip(tripId);
  hub.broadcast(tripId, { type: "calendar_updated" });
  res.status(204).end();
});
