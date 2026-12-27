import { query } from "../db.js";

/**
 * A booking may be deleted while others still have the trip open. Their next save drops the
 * link to it instead of failing as a whole.
 */
export async function existingBookingIds(tripId: string, ids: Array<string | null | undefined>): Promise<Set<string>> {
  const asked = ids.filter((id): id is string => Boolean(id));
  if (asked.length === 0) return new Set();
  const rows = await query<{ id: string }>(
    "SELECT id::text AS id FROM trip_bookings WHERE trip_id = $1 AND id::text = ANY($2::text[])",
    [tripId, asked]
  );
  return new Set(rows.map((row) => row.id));
}
