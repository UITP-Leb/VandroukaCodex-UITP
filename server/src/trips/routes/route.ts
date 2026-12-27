import { Router } from "express";
import { z } from "zod";
import { queryOne, runInTransaction } from "../../db.js";
import type { AuthedRequest } from "../../auth/middleware.js";
import { assertTripMember, authorizeTrip } from "../access.js";
import { touchTrip } from "../onboarding.js";
import { loadRouteSection } from "../sectionLoaders.js";
import { hub } from "../../ws/hub.js";
import { uuid } from "../../lib/ids.js";
import { existingBookingIds } from "../bookingLinks.js";
import { rebuildCalendarFromRouteInTx } from "../calendarFromRoute.js";
import { getEffectiveBillingAccess } from "../../billing/service.js";
import { estimateLocalTransportBetweenCoordinates } from "../transportEstimator.js";
import { routeGraphIssues } from "../routeGraphValidation.js";
import type { DbClient } from "../../db.js";
import { inclusiveTripDays } from "../../lib/strictTripDates.js";
import { ensureTripTravelDatesInTx, loadTripTravelDates } from "../../lib/tripTravelDates.js";
import { unnamedStopCopy, userMessageLocale, type PublicMessageLocale } from "../../lib/publicMessageCopy.js";

export const routeRouter = Router({ mergeParams: true });

/** A stop may have no time or a note instead of it, but not a time that does not exist. */
function isPossibleTime(time: string): boolean {
  const clock = /^\s*(\d{1,2}):(\d{2})/.exec(time);
  return !clock || (Number(clock[1]) < 24 && Number(clock[2]) < 60);
}

const stopSchema = z.object({
  id: z.string().optional(),
  type: z
    .enum(["attraction", "accommodation", "restaurant", "transport", "fuel", "walk", "note", "service", "start", "custom", "free-day"])
    .optional(),
  placeId: z.string().nullable().optional(),
  place_id: z.string().nullable().optional(),
  anchorId: z.string().nullable().optional(),
  day: z.number().int(),
  time: z.string().refine(isPossibleTime, "Time does not exist"),
  name: z.string(),
  description: z.string().optional(),
  coordinates: z
    .tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)])
    .refine(([lat, lng]) => lat !== 0 || lng !== 0, "Coordinates cannot be [0,0]"),
  image: z.string().nullable().optional(),
  tags: z.array(z.any()).optional(),
  show_start: z.boolean().optional(),
  showStart: z.boolean().optional(),
  city: z.string().nullable().optional(),
  region: z.string().nullable().optional(),
  source: z
    .enum(["site-places", "provider", "external-search", "estimated", "user-choice"])
    .optional(),
  requiresUserChoice: z.boolean().optional(),
  requires_user_choice: z.boolean().optional(),
  actionUrl: z.string().nullable().optional(),
  action_url: z.string().nullable().optional(),
  cost: z.unknown().optional(),
  cost_json: z.unknown().optional(),
  estimatedDurationMinutes: z.number().int().min(0).nullable().optional(),
  estimated_duration_minutes: z.number().int().min(0).nullable().optional(),
  position: z.number().optional(),
});

const legSchema = z.object({
  id: z.string().optional(),
  from_stop_id: z.string().optional(),
  fromStopId: z.string().optional(),
  to_stop_id: z.string().optional(),
  toStopId: z.string().optional(),
  mode: z.enum(["drive", "bus", "train", "flight", "walk", "transit"]),
  duration: z.string(),
  distance: z.string(),
  via: z.string().optional(),
  segments: z.array(z.unknown()).optional(),
  segments_json: z.array(z.unknown()).optional(),
  booked_booking_id: z.string().optional().nullable(),
  bookedBookingId: z.string().optional().nullable(),
  position: z.number().optional(),
});

const routePutSchema = z.object({
  stops: z.array(stopSchema),
  legs: z.array(legSchema),
  /** The route this change is based on. Without it the route is replaced as is. */
  revision: z.string().max(64).optional(),
}).superRefine((route, ctx) => {
  for (const issue of routeGraphIssues(route)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: issue.path, message: issue.code });
  }
});

const FREE_ROUTE_POINTS = 5;

function countedRoutePointCount(stops: z.infer<typeof stopSchema>[]): number {
  return stops.filter((stop) => {
    const type = stop.type ?? "attraction";
    // Automatically generated meal/stay/transit/service slots do not consume the
    // free tourist-point allowance. Catalog attractions and manual custom POIs do.
    return type === "attraction" || type === "custom";
  }).length;
}

/**
 * True when the plan allows fewer points than submitted. A route that is already longer, for
 * example from the time of a paid plan, may be edited and shortened, but not extended.
 */
async function exceedsFreePlan(
  client: DbClient,
  tripId: string,
  stops: z.infer<typeof stopSchema>[]
): Promise<boolean> {
  const submitted = countedRoutePointCount(stops);
  if (submitted <= FREE_ROUTE_POINTS) return false;
  const saved = await client.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM route_stops WHERE trip_id = $1 AND stop_type IN ('attraction', 'custom')",
    [tripId]
  );
  return submitted > (saved.rows[0]?.count ?? 0);
}

/** Only an empty name or a whole service string counts: a real name may contain such a word. */
function isUnnamed(name: string): boolean {
  return /^(?:нет названия|без названия|no name|untitled|unknown)?$/i.test(name.trim());
}

function savedStopName(stop: z.infer<typeof stopSchema>, index: number, locale: PublicMessageLocale): string {
  return isUnnamed(stop.name) ? unnamedStopCopy(locale, stop.type, stop.day, index + 1) : stop.name.trim();
}

function formatEstimatedDuration(minutes: number): string {
  const total = Math.max(1, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours > 0 && rest > 0) return `≈${hours} ч ${rest} мин`;
  if (hours > 0) return `≈${hours} ч`;
  return `≈${rest} мин`;
}

function formatEstimatedDistance(km: number): string {
  if (!Number.isFinite(km) || km <= 0) return "—";
  if (km < 1) return `≈${Math.max(1, Math.round(km * 1000))} м`;
  return `≈${km < 10 ? km.toFixed(1) : Math.round(km)} км`;
}

/**
 * True when the submitted route puts a stop on a day the trip does not have: the calendar
 * could not show it. A stop saved there earlier may stay, so that such a route can still be edited.
 */
async function hasStopOutsideTrip(
  client: DbClient,
  tripId: string,
  stops: z.infer<typeof stopSchema>[]
): Promise<boolean> {
  const dates = await loadTripTravelDates(client, tripId);
  const tripDays = dates ? inclusiveTripDays(dates.startDate, dates.endDate) : 0;
  const lastDay = tripDays > 0 ? tripDays : Number.POSITIVE_INFINITY;
  const outside = stops.filter((stop) => stop.day < 1 || stop.day > lastDay);
  if (outside.length === 0) return false;
  const saved = await client.query<{ id: string; day: number }>("SELECT id, day FROM route_stops WHERE trip_id = $1", [
    tripId,
  ]);
  const savedDay = new Map(saved.rows.map((stop) => [stop.id, stop.day]));
  return outside.some((stop) => !stop.id || savedDay.get(stop.id) !== stop.day);
}

routeRouter.get("/", async (req: AuthedRequest, res) => {
  const tripId = req.params.tripId!;
  const access = await authorizeTrip(tripId, req.user!.sub, "route:read");
  if (!access.ok) return res.status(access.status).json({ error: access.error, code: access.code });

  // Route reads are intentionally side-effect free. Legacy synthetic stops
  // are filtered by loadRouteSection; opening the route must never rebuild or
  // redistribute user-selected points.

  res.json(await loadRouteSection(tripId));
});

routeRouter.put("/", async (req: AuthedRequest, res) => {
  const tripId = req.params.tripId!;
  const access = await assertTripMember(tripId, req.user!.sub, "route:write");
  if (!access) return res.status(404).json({ error: "Trip not found" });

  const parsed = routePutSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });

  const billing = await getEffectiveBillingAccess(req.user!.sub, tripId);
  const author = parsed.data.stops.some((stop) => isUnnamed(stop.name))
    ? await queryOne<{ profile_json: unknown }>("SELECT profile_json FROM users WHERE id = $1", [req.user!.sub])
    : null;
  const nameLocale = userMessageLocale(author?.profile_json, req.get("accept-language"));

  const stopIdMap = new Map<string, string>();
  const stopMetaById = new Map<string, { coordinates: [number, number]; type: string }>();

  const refusal = await runInTransaction(async (client) => {
    // Serialize full route replacements for this trip. This prevents two requests
    // from interleaving DELETE/INSERT operations across their transactions.
    const locked = await client.query("SELECT id FROM trips WHERE id = $1 FOR UPDATE", [tripId]);
    if (!locked.rowCount) throw new Error("Trip not found during route save");
    if (parsed.data.revision !== undefined) {
      // Somebody else has changed the route since: saving this copy would undo their work.
      const current = await loadRouteSection(tripId);
      if (current.revision !== parsed.data.revision) {
        return { error: "The route has changed", code: "ROUTE_REVISION_CONFLICT", route: current };
      }
    }
    if (billing.tier === "FREE" && (await exceedsFreePlan(client, tripId, parsed.data.stops))) {
      return {
        error: `The free plan allows up to ${FREE_ROUTE_POINTS} route points`,
        code: "ROUTE_POINT_LIMIT",
        maxRoutePoints: FREE_ROUTE_POINTS,
      };
    }
    if (await hasStopOutsideTrip(client, tripId, parsed.data.stops)) {
      return { error: "A route stop is outside the trip dates", code: "ROUTE_DAY_OUT_OF_RANGE" };
    }
    // A stop or leg that stays keeps its id: pages opened by others refer to it.
    const savedIds = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM route_stops WHERE trip_id = $1
       UNION SELECT id::text FROM route_legs WHERE trip_id = $1`,
      [tripId]
    );
    const reusableIds = new Set(savedIds.rows.map((row) => row.id));
    const keptId = (id: string | undefined) => (id !== undefined && reusableIds.delete(id) ? id : null);
    await client.query("DELETE FROM route_legs WHERE trip_id = $1", [tripId]);
    await client.query("DELETE FROM route_stops WHERE trip_id = $1", [tripId]);

    for (const [idx, stop] of parsed.data.stops.entries()) {
      const clientId = stop.id ?? `stop-${idx}`;
      const savedId = keptId(stop.id);
      const newId = savedId ?? uuid();
      stopIdMap.set(clientId, newId);
      stopMetaById.set(newId, { coordinates: stop.coordinates, type: stop.type ?? "attraction" });
      const [lat, lng] = stop.coordinates;
      const cost = stop.cost ?? stop.cost_json ?? null;
      await client.query(
        `INSERT INTO route_stops (
           id, trip_id, day, time, name, description, lat, lng, image, tags_json, show_start, position,
           stop_type, place_id, city, region, source, requires_user_choice, action_url, cost_json,
           estimated_duration_minutes
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12,
           $13, $14, $15, $16, $17, $18, $19, $20::jsonb, $21
         )`,
        [
          newId,
          tripId,
          stop.day,
          stop.time,
          savedStopName(stop, idx, nameLocale),
          stop.description ?? "",
          lat,
          lng,
          stop.image ?? null,
          JSON.stringify(stop.tags ?? []),
          stop.show_start ?? stop.showStart ?? false,
          stop.position ?? idx,
          stop.type ?? "attraction",
          stop.place_id ?? stop.placeId ?? (stop.type === "attraction" && !savedId ? stop.id ?? null : null),
          stop.city ?? null,
          stop.region ?? null,
          stop.source ?? (stop.type === "attraction" || !stop.type ? "site-places" : "external-search"),
          stop.requires_user_choice ?? stop.requiresUserChoice ?? false,
          stop.action_url ?? stop.actionUrl ?? null,
          cost ? JSON.stringify(cost) : null,
          stop.estimated_duration_minutes ?? stop.estimatedDurationMinutes ?? null,
        ]
      );
    }

    const bookingIds = await existingBookingIds(
      tripId,
      parsed.data.legs.map((leg) => leg.booked_booking_id ?? leg.bookedBookingId)
    );
    for (const [idx, leg] of parsed.data.legs.entries()) {
      const bookingId = leg.booked_booking_id ?? leg.bookedBookingId;
      const fromRaw = leg.from_stop_id ?? leg.fromStopId ?? "";
      const toRaw = leg.to_stop_id ?? leg.toStopId ?? "";
      // Never use arbitrary client-provided route_stops IDs as foreign keys.
      // Both endpoints must come from the stops in this same submission.
      const fromId = stopIdMap.get(fromRaw)!;
      const toId = stopIdMap.get(toRaw)!;
      const legId = keptId(leg.id) ?? uuid();
      const fromMeta = stopMetaById.get(fromId);
      const toMeta = stopMetaById.get(toId);
      const estimate =
        fromMeta && toMeta && fromMeta.type !== "free-day" && toMeta.type !== "free-day"
          ? estimateLocalTransportBetweenCoordinates(
              { lat: fromMeta.coordinates[0], lon: fromMeta.coordinates[1] },
              { lat: toMeta.coordinates[0], lon: toMeta.coordinates[1] },
              leg.mode
            )
          : null;
      const duration = estimate ? formatEstimatedDuration(estimate.durationMinutes) : leg.duration;
      const distance = estimate ? formatEstimatedDistance(estimate.distanceKm) : leg.distance;
      const via = estimate?.via.length ? estimate.via.join(" → ") : (leg.via ?? null);
      await client.query(
        `INSERT INTO route_legs (id, trip_id, from_stop_id, to_stop_id, mode, duration, distance, via, segments_json, booked_booking_id, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
        [
          legId,
          tripId,
          fromId,
          toId,
          leg.mode,
          duration,
          distance,
          via,
          (leg.segments_json ?? leg.segments) ? JSON.stringify(leg.segments_json ?? leg.segments) : null,
          bookingId && bookingIds.has(bookingId) ? bookingId : null,
          leg.position ?? idx,
        ]
      );
    }

    // A trip without chosen dates keeps the ones its first content was put on.
    if (parsed.data.stops.length > 0) await ensureTripTravelDatesInTx(client, tripId);
    await rebuildCalendarFromRouteInTx(client, tripId);
    return null;
  });
  if (refusal) return res.status(refusal.code === "ROUTE_POINT_LIMIT" ? 402 : 409).json(refusal);

  await touchTrip(tripId);
  hub.broadcast(tripId, { type: "route_updated" });
  hub.broadcast(tripId, { type: "calendar_updated" });

  res.json(await loadRouteSection(tripId));
});
