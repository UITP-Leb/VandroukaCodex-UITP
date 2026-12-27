import { query, queryOne } from "../db.js";
import { stableBelarusTravelId, type BelarusTravelCard } from "./belarusTravel.js";
import { mergedCardSql } from "./contracts.js";

export type BelarusTravelRow = {
  id: string;
  lat: string;
  lng: string;
  city: string | null;
  moderated_at: Date | string | null;
};

// The record of a merged place is settled like a reviewed one: its own page must not bring it back to the catalog.
const COLUMNS = `id, lat::text, lng::text, city,
  COALESCE(moderated_at, CASE WHEN ${mergedCardSql("location_catalog")} THEN now() END) AS moderated_at`;
const SAME_PLACE_KM = 3;

function normalize(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[«»„“”"'’`]/g, "")
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9]+/gi, " ")
    .trim();
}

function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (value: number) => value * Math.PI / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

/**
 * The catalog row of a source page. The page itself decides: its address, its reference or the id made of them.
 * A row found by its name must not belong to another page of the source and must stand at the same place,
 * because many places share a name («Агроэкоусадьба», «Памятник Ленину»), also within one city. The archived
 * record of a merged place has the same name and point as the card that stays, so it is left out.
 */
export async function findBelarusTravelRow(card: BelarusTravelCard, ids: Array<string | undefined> = []): Promise<BelarusTravelRow | null> {
  const own = await queryOne<BelarusTravelRow>(
    `SELECT ${COLUMNS} FROM location_catalog
     WHERE rtrim(COALESCE(source_url, ''), '/') = rtrim($1, '/') OR source_reference = $2 OR id = ANY($3::text[])
     ORDER BY rtrim(COALESCE(source_url, ''), '/') = rtrim($1, '/') DESC, COALESCE(source_reference = $2, false) DESC, id
     LIMIT 1`,
    [card.sourceUrl, `belarus.travel:${card.slug}`, [stableBelarusTravelId(card.sourceUrl), ...ids.filter(Boolean)]],
  );
  if (own) return own;

  const named = await query<BelarusTravelRow>(
    `SELECT ${COLUMNS} FROM location_catalog
     WHERE btrim(regexp_replace(
         translate(lower(COALESCE(NULLIF(name_ru, ''), name)), 'ё«»„“”"''’\`', 'е'), '[^a-zа-я0-9]+', ' ', 'g'
       )) = $1
       AND COALESCE(source_url, '') !~* '^https?://([a-z0-9-]+\\.)*belarus\\.travel/'
       AND COALESCE(source_reference, '') NOT LIKE 'belarus.travel:%'
       AND NOT ${mergedCardSql("location_catalog")}
     ORDER BY id`,
    [normalize(card.title)],
  );
  if (card.latitude == null || card.longitude == null) {
    const city = normalize(card.city);
    return named.find((row) => city !== "" && normalize(row.city) === city) ?? null;
  }
  const nearest = named
    .map((row) => ({ row, km: distanceKm(card.latitude!, card.longitude!, Number(row.lat), Number(row.lng)) }))
    .filter(({ km }) => km <= SAME_PLACE_KM)
    .sort((a, b) => a.km - b.km)[0];
  return nearest?.row ?? null;
}
