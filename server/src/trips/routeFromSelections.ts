import type { DbClient } from "../db/pool.js";
import { lockTrip, query, withTransaction } from "../db.js";
import { uuid } from "../lib/ids.js";
import { hub } from "../ws/hub.js";
import { rebuildCalendarFromRouteInTx } from "./calendarFromRoute.js";
import { ensureTripTravelDatesInTx, tripDurationDays } from "../lib/tripTravelDates.js";
import { parseCreationState } from "./creationState.js";
import { inclusiveTripDays } from "../lib/strictTripDates.js";
import {
  attractionStop,
  buildEnhancedRoutePlanFromPlaces,
  defaultLegModeBetween,
  describeLegBetween,
  preferredTransportToLegMode,
  type PlannedRouteLeg,
  type PlannedRouteStop,
  type RoutePlaceInput,
} from "./routeEnhancements.js";
import { findStopSlot } from "./routePlacement.js";
import { catalogPhotoPublicPath } from "../catalog/photos.js";

type SelectedRow = {
  catalog_location_id: string;
  lat: string;
  lng: string;
  name: string;
  description: string;
  image: string | null;
  has_stored_photo: boolean | null;
  city: string | null;
  region: string | null;
};

type TransportBookingRow = {
  id: string;
  title: string;
  transport_mode: string | null;
  offer_id: string | null;
};

function legModeForBooking(mode: string | null): string {
  if (mode === "bus" || mode === "train" || mode === "flight" || mode === "walk") return mode;
  return "drive";
}

/** Re-attach confirmed transport bookings to the given new legs when possible. */
async function attachBookingsToLegs(client: DbClient, tripId: string, newLegIds: Set<string>): Promise<void> {
  if (newLegIds.size === 0) return;
  const bookings = await client.query<TransportBookingRow>(
    `SELECT id, title, transport_mode, offer_id
     FROM trip_bookings
     WHERE trip_id = $1 AND status = 'confirmed' AND type IN ('ticket', 'transfer')
     ORDER BY created_at ASC`,
    [tripId]
  );
  if (bookings.rows.length === 0) return;

  const legs = await client.query<{
    id: string;
    from_stop_id: string;
    to_stop_id: string;
    position: number;
    booked_booking_id: string | null;
  }>(
    `SELECT id, from_stop_id, to_stop_id, position, booked_booking_id
     FROM route_legs WHERE trip_id = $1 ORDER BY position ASC`,
    [tripId]
  );

  const stops = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM route_stops WHERE trip_id = $1",
    [tripId]
  );
  const stopName = new Map(stops.rows.map((s) => [s.id, s.name.toLowerCase()]));

  const usedBookingIds = new Set(legs.rows.flatMap((leg) => leg.booked_booking_id ?? []));

  for (const leg of legs.rows) {
    if (leg.booked_booking_id || !newLegIds.has(leg.id)) continue;
    const fromName = stopName.get(leg.from_stop_id) ?? "";
    const toName = stopName.get(leg.to_stop_id) ?? "";

    const match = bookings.rows.find((booking) => {
      if (usedBookingIds.has(booking.id)) return false;
      const title = booking.title.toLowerCase();
      const fromToken = fromName.split(/\s+/)[0] ?? "";
      const toToken = toName.split(/\s+/)[0] ?? "";
      if (fromToken.length < 3 || toToken.length < 3) return false;
      return title.includes(fromToken) && title.includes(toToken);
    });

    if (!match) continue;
    usedBookingIds.add(match.id);
    await client.query(
      `UPDATE route_legs
       SET mode = $1, booked_booking_id = $2
       WHERE id = $3`,
      [legModeForBooking(match.transport_mode), match.id, leg.id]
    );
  }
}

function selectedLocationsQuery(): string {
  return `SELECT tls.catalog_location_id,
                 COALESCE(lc.lat, tls.lat) AS lat,
                 COALESCE(lc.lng, tls.lng) AS lng,
                 COALESCE(NULLIF(lc.name_ru, ''), NULLIF(lc.name, ''), tls.name) AS name,
                 COALESCE(lc.description, tls.description) AS description,
                 lc.image,
                 (lcp.catalog_id IS NOT NULL) AS has_stored_photo,
                 lc.city,
                 lc.region
          FROM trip_location_selections tls
          LEFT JOIN location_catalog lc ON lc.id = tls.catalog_location_id
          LEFT JOIN location_catalog_photos lcp ON lcp.catalog_id = lc.id
          WHERE tls.trip_id = $1
          ORDER BY tls.position ASC, tls.created_at ASC, tls.selection_id ASC`;
}

function selectedRowsToRoutePlaces(rows: SelectedRow[]): RoutePlaceInput[] {
  return rows.map((row) => ({
    id: row.catalog_location_id,
    name: row.name,
    description: row.description,
    lat: Number(row.lat),
    lng: Number(row.lng),
    image: normalizedCatalogImage(row),
    city: row.city,
    region: row.region,
  }));
}

function normalizedCatalogImage(row: SelectedRow): string | null {
  if (row.has_stored_photo) {
    return catalogPhotoPublicPath(row.catalog_location_id);
  }

  const image = row.image?.trim();
  if (!image) return null;

  // Persist only browser-resolvable images. Plain filenames/notes from imports
  // become broken card photos, so let the UI render the text-only card instead.
  if (/^(https?:\/\/|\/|data:image\/)/i.test(image)) return image;
  return null;
}

async function travelerCountForTrip(client: DbClient, tripId: string): Promise<number> {
  const members = await client.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM trip_members WHERE trip_id = $1",
    [tripId]
  );
  return Math.max(1, Number(members.rows[0]?.count ?? 0));
}

async function insertStop(
  client: DbClient,
  tripId: string,
  stopId: string,
  stop: PlannedRouteStop,
  index: number
): Promise<void> {
  await client.query(
    `INSERT INTO route_stops (
       id, trip_id, day, time, name, description, lat, lng, image, tags_json, show_start, position,
       stop_type, place_id, city, region, source, requires_user_choice, action_url, cost_json,
       estimated_duration_minutes
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12,
       $13, $14, $15, $16, $17, $18, $19, $20::jsonb, $21
     )`,
    [
      stopId,
      tripId,
      stop.day,
      stop.time,
      stop.name,
      stop.description,
      stop.lat,
      stop.lng,
      stop.image ?? null,
      JSON.stringify(stop.tags ?? []),
      stop.showStart ?? index === 0,
      index,
      stop.type,
      stop.placeId ?? null,
      stop.city ?? null,
      stop.region ?? null,
      stop.source,
      stop.requiresUserChoice ?? false,
      stop.actionUrl ?? null,
      stop.cost ? JSON.stringify(stop.cost) : null,
      stop.estimatedDurationMinutes ?? null,
    ]
  );
}

async function insertLeg(
  client: DbClient,
  tripId: string,
  fromStopId: string,
  toStopId: string,
  leg: Pick<PlannedRouteLeg, "mode" | "duration" | "distance" | "via">,
  index: number
): Promise<string> {
  const legId = uuid();
  await client.query(
    `INSERT INTO route_legs (
       id, trip_id, from_stop_id, to_stop_id, mode, duration, distance, via, segments_json, booked_booking_id, position
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, NULL, $9)`,
    [legId, tripId, fromStopId, toStopId, leg.mode, leg.duration, leg.distance, leg.via ?? null, index]
  );
  return legId;
}

/** Builds the whole route and returns the ids of its legs. */
async function buildAndInsertEnhancedRoute(
  client: DbClient,
  tripId: string,
  rows: SelectedRow[],
  tripDays: number,
  travelDates: { startDate: string; endDate: string } | null
): Promise<Set<string>> {
  const tripRow = await client.query<{
    total_budget: string;
    currency: string;
    creation_state_json: unknown;
  }>("SELECT total_budget, currency, creation_state_json FROM trips WHERE id = $1", [tripId]);
  const creationState = parseCreationState(tripRow.rows[0]?.creation_state_json);

  const plan = buildEnhancedRoutePlanFromPlaces(selectedRowsToRoutePlaces(rows), {
    tripDays,
    travelerCount: await travelerCountForTrip(client, tripId),
    budgetAmount: Number(tripRow.rows[0]?.total_budget ?? creationState?.budgetAmount ?? 0),
    budgetCurrency: tripRow.rows[0]?.currency ?? creationState?.budgetCurrency ?? "BYN",
    budgetAllocation: creationState?.budgetAllocation,
    startDate: travelDates?.startDate,
    endDate: travelDates?.endDate,
    preferredTransport: creationState?.transport?.preferredTransport,
  });

  const stopIdMap = new Map<string, string>();

  for (const [index, stop] of plan.stops.entries()) {
    const stopId = uuid();
    stopIdMap.set(stop.id, stopId);

    await insertStop(client, tripId, stopId, stop, index);
  }

  const legIds = new Set<string>();
  for (const [index, leg] of plan.legs.entries()) {
    const fromId = stopIdMap.get(leg.fromStopId);
    const toId = stopIdMap.get(leg.toStopId);
    if (!fromId || !toId) continue;

    legIds.add(await insertLeg(client, tripId, fromId, toId, leg, index));
  }
  return legIds;
}

/** Build the route of a trip that has saved places but no stops yet. An existing route is never replaced. */
async function restoreMissingRoute(tripId: string): Promise<boolean> {
  const restored = await withTransaction(async (client) => {
    if (!(await lockTrip(client, tripId))) return false;
    const existing = await client.query("SELECT 1 FROM route_stops WHERE trip_id = $1 LIMIT 1", [tripId]);
    if (existing.rowCount) return false;
    const selected = await client.query("SELECT 1 FROM trip_location_selections WHERE trip_id = $1 LIMIT 1", [tripId]);
    if (!selected.rowCount) return false;
    await rebuildRouteFromLocationSelectionsInTx(client, tripId);
    return true;
  });
  if (restored) {
    hub.broadcast(tripId, { type: "route_updated" });
    hub.broadcast(tripId, { type: "calendar_updated" });
  }
  return restored;
}

/** Trips still in the creation wizard get their route when the wizard ends. */
const FINISHED_TRIP_SQL = "COALESCE(t.creation_state_json->>'onboardingCompleted', 'true') <> 'false'";

/**
 * Repair trips created while route persistence was unavailable. Existing routes are untouched, and
 * so are the trips whose places were edited later: an empty route there is the travellers' choice.
 */
export async function backfillMissingRoutesFromSelections(): Promise<void> {
  const creationRows = await query<{
    trip_id: string;
    owner_id: string;
    creation_state_json: unknown;
  }>(
    `SELECT t.id AS trip_id, t.owner_id, t.creation_state_json
     FROM trips t
     WHERE NOT EXISTS (SELECT 1 FROM route_stops rs WHERE rs.trip_id = t.id)
       AND NOT EXISTS (SELECT 1 FROM trip_location_selection_audit a WHERE a.trip_id = t.id)
       AND ${FINISHED_TRIP_SQL}
       AND jsonb_typeof(t.creation_state_json #> '{routePlanning,selectedRouteStops}') = 'array'
       AND t.creation_state_json #> '{routePlanning,selectedRouteStops}' <> '[]'::jsonb`
  );

  for (const row of creationRows) {
    const state = parseCreationState(row.creation_state_json);
    const rawStops = state?.routePlanning.selectedRouteStops ?? [];
    const locationIds = rawStops.flatMap((raw) => {
      if (!raw || typeof raw !== "object") return [];
      const placeId = (raw as Record<string, unknown>).placeId;
      return typeof placeId === "string" && placeId.trim() ? [placeId] : [];
    });
    try {
      for (const [position, locationId] of [...new Set(locationIds)].entries()) {
        await query(
          `INSERT INTO trip_location_selections (
             trip_id, catalog_location_id, added_by, lat, lng, name, description, position
           )
           SELECT $1, lc.id, $2, lc.lat, lc.lng,
                  COALESCE(NULLIF(lc.name_ru, ''), lc.name), lc.description, $3
           FROM location_catalog lc
           WHERE lc.id = $4
           ON CONFLICT (trip_id, catalog_location_id) DO NOTHING`,
          [row.trip_id, row.owner_id, position, locationId]
        );
      }
    } catch (error) {
      console.warn(`[route] could not restore the places of trip ${row.trip_id}:`, error);
    }
  }

  const rows = await query<{ trip_id: string }>(
    `SELECT DISTINCT tls.trip_id
     FROM trip_location_selections tls
     JOIN trips t ON t.id = tls.trip_id
     WHERE NOT EXISTS (
       SELECT 1 FROM route_stops rs WHERE rs.trip_id = tls.trip_id
     )
       AND NOT EXISTS (
         SELECT 1 FROM trip_location_selection_audit a
         WHERE a.trip_id = tls.trip_id AND a.event_type = 'remove'
       )
       AND ${FINISHED_TRIP_SQL}
     ORDER BY tls.trip_id`
  );

  let repaired = 0;
  for (const row of rows) {
    try {
      if (await restoreMissingRoute(row.trip_id)) repaired += 1;
    } catch (error) {
      console.warn(`[route] could not restore the route of trip ${row.trip_id}:`, error);
    }
  }
  if (repaired > 0) console.log(`[route] repaired ${repaired} trip(s) from saved selections`);
}

export async function rebuildRouteFromLocationSelectionsInTx(
  client: DbClient,
  tripId: string
): Promise<void> {
  const selected = await client.query<SelectedRow>(selectedLocationsQuery(), [tripId]);

  await client.query("DELETE FROM route_legs WHERE trip_id = $1", [tripId]);
  await client.query("DELETE FROM route_stops WHERE trip_id = $1", [tripId]);

  const rows = selected.rows;
  if (rows.length === 0) {
    // Keep the calendar synchronized when the last selected point is removed.
    await rebuildCalendarFromRouteInTx(client, tripId);
    return;
  }

  const travelDates = await ensureTripTravelDatesInTx(client, tripId);
  const tripDays = travelDates
    ? tripDurationDays(travelDates.startDate, travelDates.endDate)
    : 3;

  const legIds = await buildAndInsertEnhancedRoute(client, tripId, rows, tripDays, travelDates);
  await attachBookingsToLegs(client, tripId, legIds);
  await rebuildCalendarFromRouteInTx(client, tripId);
}

/** Catalog ids of the places chosen for the trip, in their saved order. */
export async function selectedCatalogIdsInTx(client: DbClient, tripId: string): Promise<string[]> {
  const rows = await client.query<{ catalog_location_id: string }>(
    `SELECT catalog_location_id FROM trip_location_selections
     WHERE trip_id = $1 ORDER BY position ASC, created_at ASC, selection_id ASC`,
    [tripId]
  );
  return rows.rows.map((row) => row.catalog_location_id);
}

type VisibleStopRow = {
  id: string;
  day: number;
  time: string;
  lat: string;
  lng: string;
  stop_type: string;
  place_id: string | null;
  is_catalog_place: boolean;
  estimated_duration_minutes: number | null;
};

type EditableStop = {
  id: string;
  day: number;
  time: string;
  type: string;
  lat: number;
  lng: number;
  durationMinutes: number | null;
  placeId: string | null;
  isCatalogPlace: boolean;
  /** Set for a stop that is not in the database yet. */
  added?: PlannedRouteStop;
};

const SAME_POINT_DEGREES = 0.0001;

/** Stops of one place. An old stop may lack the catalog id: then it is recognised by its exact point. */
function isStopOfPlace(stop: EditableStop, place: { id: string; lat: number; lng: number }): boolean {
  if (stop.placeId === place.id) return true;
  return stop.type === "attraction"
    && !stop.isCatalogPlace
    && Math.abs(stop.lat - place.lat) < SAME_POINT_DEGREES
    && Math.abs(stop.lng - place.lng) < SAME_POINT_DEGREES;
}

/**
 * Brings the route in line with a change of the chosen places and touches nothing else: own stops,
 * days, times and transport set by the travellers stay. The caller holds the trip lock.
 */
export async function applySelectionChangeToRouteInTx(
  client: DbClient,
  tripId: string,
  change: { before: string[]; after: string[]; position?: number }
): Promise<void> {
  const before = new Set(change.before);
  const after = new Set(change.after);
  const removedIds = change.before.filter((id) => !after.has(id));
  const addedIds = change.after.filter((id) => !before.has(id));
  const keptBefore = change.before.filter((id) => after.has(id));
  const keptAfter = change.after.filter((id) => before.has(id));
  const reordered = keptBefore.some((id, index) => id !== keptAfter[index]);
  if (removedIds.length === 0 && addedIds.length === 0 && !reordered) return;

  const stopRows = await client.query<VisibleStopRow>(
    `SELECT rs.id, rs.day, rs.time, rs.lat, rs.lng, rs.stop_type, rs.place_id,
            EXISTS (SELECT 1 FROM location_catalog lc WHERE lc.id = rs.place_id) AS is_catalog_place,
            rs.estimated_duration_minutes
     FROM route_stops rs
     WHERE rs.trip_id = $1 AND rs.stop_type <> 'free-day' AND rs.requires_user_choice = false
     ORDER BY rs.position ASC, rs.day ASC, rs.time ASC`,
    [tripId]
  );
  if (stopRows.rows.length === 0) {
    if (addedIds.length > 0) await rebuildRouteFromLocationSelectionsInTx(client, tripId);
    return;
  }

  let stops: EditableStop[] = stopRows.rows.map((row) => ({
    id: row.id,
    day: row.day,
    time: row.time,
    type: row.stop_type,
    lat: Number(row.lat),
    lng: Number(row.lng),
    durationMinutes: row.estimated_duration_minutes,
    placeId: row.place_id,
    isCatalogPlace: row.is_catalog_place,
  }));

  if (removedIds.length > 0) {
    const removed = await client.query<{ id: string; lat: string; lng: string }>(
      "SELECT id, lat, lng FROM location_catalog WHERE id = ANY($1::text[])",
      [removedIds]
    );
    const places = removed.rows.map((row) => ({ id: row.id, lat: Number(row.lat), lng: Number(row.lng) }));
    stops = stops.filter((stop) => !places.some((place) => isStopOfPlace(stop, place)));
  }

  if (reordered) {
    // The places change seats; the day and time belong to the seat.
    const rank = new Map(keptAfter.map((id, index) => [id, index]));
    const seats = stops.flatMap((stop, index) => (stop.placeId && rank.has(stop.placeId) ? [index] : []));
    const seated = seats
      .map((index) => stops[index]!)
      .sort((a, b) => rank.get(a.placeId!)! - rank.get(b.placeId!)!);
    const arranged = [...stops];
    for (const [order, index] of seats.entries()) {
      arranged[index] = { ...seated[order]!, day: stops[index]!.day, time: stops[index]!.time };
    }
    stops = arranged;
  }

  const creationRow = await client.query<{ creation_state_json: unknown }>(
    "SELECT creation_state_json FROM trips WHERE id = $1",
    [tripId]
  );
  const preferredTransport = parseCreationState(creationRow.rows[0]?.creation_state_json)?.transport
    ?.preferredTransport;

  if (addedIds.length > 0) {
    const travelDates = await ensureTripTravelDatesInTx(client, tripId);
    const tripDays = travelDates
      ? Math.max(1, inclusiveTripDays(travelDates.startDate, travelDates.endDate))
      : Math.max(3, ...stops.map((stop) => stop.day));
    const selected = await client.query<SelectedRow>(selectedLocationsQuery(), [tripId]);
    const placeById = new Map(selectedRowsToRoutePlaces(selected.rows).map((place) => [place.id, place]));
    for (const id of addedIds) {
      const place = placeById.get(id);
      if (!place || stops.some((stop) => isStopOfPlace(stop, place))) continue;
      const following = change.after
        .slice(change.after.indexOf(id) + 1)
        .map((nextId) => stops.findIndex((stop) => stop.placeId === nextId))
        .find((index) => index >= 0);
      const slot = findStopSlot(stops, place, {
        tripDays,
        mode: preferredTransportToLegMode(preferredTransport),
        ...(change.position !== undefined ? { position: change.position } : { before: following }),
      });
      const added = attractionStop(place, slot.index, { day: slot.day, time: slot.time, visitMinutes: 120 });
      stops.splice(slot.index, 0, {
        id: uuid(),
        day: slot.day,
        time: slot.time,
        type: added.type,
        lat: place.lat,
        lng: place.lng,
        durationMinutes: added.estimatedDurationMinutes ?? null,
        placeId: place.id,
        isCatalogPlace: true,
        added,
      });
    }
  }

  await saveEditedStops(client, tripId, stops, preferredTransport);
  await rebuildCalendarFromRouteInTx(client, tripId);
}

async function saveEditedStops(
  client: DbClient,
  tripId: string,
  stops: EditableStop[],
  preferredTransport: string | null | undefined
): Promise<void> {
  const legRows = await client.query<{
    id: string;
    from_stop_id: string;
    to_stop_id: string;
    mode: PlannedRouteLeg["mode"];
    position: number;
  }>(
    "SELECT id, from_stop_id, to_stop_id, mode, position FROM route_legs WHERE trip_id = $1 ORDER BY position ASC",
    [tripId]
  );

  // Old placeholders ("choose a hotel", "free day") are shown nowhere and leave
  // with the first change, exactly as when the route page saves the route.
  await client.query("DELETE FROM route_stops WHERE trip_id = $1 AND NOT (id::text = ANY($2::text[]))", [
    tripId,
    stops.map((stop) => stop.id),
  ]);
  for (const [index, stop] of stops.entries()) {
    if (stop.added) {
      await insertStop(client, tripId, stop.id, { ...stop.added, showStart: index === 0 }, index);
      continue;
    }
    await client.query(
      "UPDATE route_stops SET day = $1, time = $2, position = $3, show_start = $4 WHERE id = $5 AND trip_id = $6",
      [stop.day, stop.time, index, index === 0, stop.id, tripId]
    );
  }

  const legByPair = new Map(legRows.rows.map((leg) => [`${leg.from_stop_id}:${leg.to_stop_id}`, leg]));
  const keptLegIds = stops.slice(0, -1).flatMap((stop, index) => {
    const leg = legByPair.get(`${stop.id}:${stops[index + 1]!.id}`);
    return leg ? [leg.id] : [];
  });
  await client.query("DELETE FROM route_legs WHERE trip_id = $1 AND NOT (id::text = ANY($2::text[]))", [
    tripId,
    keptLegIds,
  ]);

  const newLegIds = new Set<string>();
  for (const [index, from] of stops.slice(0, -1).entries()) {
    const to = stops[index + 1]!;
    const kept = legByPair.get(`${from.id}:${to.id}`);
    if (kept) {
      if (kept.position !== index) {
        await client.query("UPDATE route_legs SET position = $1 WHERE id = $2", [index, kept.id]);
      }
      continue;
    }
    // The part of the way that was split or joined keeps the transport chosen for it.
    const chosen = legRows.rows.find(
      (leg) => (leg.from_stop_id === from.id || leg.to_stop_id === to.id) && leg.mode !== "walk" && leg.mode !== "flight"
    )?.mode;
    const usual = defaultLegModeBetween(from, to, preferredTransport);
    const mode = usual === "walk" ? usual : chosen ?? usual;
    newLegIds.add(
      await insertLeg(client, tripId, from.id, to.id, { mode, ...describeLegBetween(from, to, mode) }, index)
    );
  }
  await attachBookingsToLegs(client, tripId, newLegIds);
}
