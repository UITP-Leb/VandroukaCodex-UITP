import { query } from "../db.js";
import { normalizeCatalogCategory } from "../catalog/contracts.js";
import { TOP_BELARUS_ATTRACTIONS, type Attraction } from "./attractions.js";
import { ATTRACTION_TRANSLATIONS } from "./attractionTranslations.js";

const LEGACY_DEMO_IDS = [
  "mir-castle",
  "nesvizh-palace",
  "national-library",
  "braslav-lakes",
  "brest-fortress",
  "zybitskaya",
  "gorky-park",
  "kamyanitsa",
];

/** IDs used by demo/default route seeds — mapped to verified catalog slugs. */
export const CANONICAL_LOCATION_IDS = {
  mirCastle: "mir-castle-mir-grodnenskaya-oblast",
  nesvizhCastle: "nesvizh-palace-and-park-ensemble-nesvizh-minskaya-oblast",
  nationalArtMuseum: "national-art-museum-minsk-minsk-city",
} as const;

function mapCategory(attraction: Attraction): string {
  if (attraction.appGroup) return attraction.appGroup;
  return normalizeCatalogCategory(attraction.category);
}

function formatPrice(entryFee: number | null): string {
  if (entryFee === null) return "Уточнять";
  if (entryFee === 0) return "Бесплатно";
  return `${entryFee} BYN`;
}

function catalogNameKey(id: string): string {
  return `catalog.${id}.name`;
}

function catalogDescriptionKey(id: string): string {
  return `catalog.${id}.description`;
}

function buildDescription(attraction: Attraction): string {
  const base = attraction.description
    .replace(/\s*Verified Belarus place from PLACES_400_VERIFIED\.md\.?\s*/gi, "")
    .trim();

  return (base || `${attraction.name}, ${attraction.city}, ${attraction.region}.`).slice(0, 2000);
}

export function estimatedDurationMinutes(value: string): number | null {
  const normalized = value.toLowerCase()
    .replaceAll(",", ".")
    .replace(/полдня\s*[-–]\s*день/, "0.5-1 день");
  const range = normalized.match(/(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*(час|мин|день|дня)/);
  const single = normalized.match(/(\d+(?:\.\d+)?)\s*(час|мин|день|дня)/);
  const match = range ?? single;
  if (!match) return null;
  const amount = range ? (Number(match[1]) + Number(match[2])) / 2 : Number(match[1]);
  const unit = match[range ? 3 : 2] ?? "";
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (unit.startsWith("мин")) return Math.round(amount);
  if (unit.startsWith("д")) return Math.round(amount * 8 * 60);
  return Math.round(amount * 60);
}

function verifiedTimestamp(value: string | undefined): string | null {
  if (!value) return null;
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime()) ? null : timestamp.toISOString();
}

function toRow(attraction: Attraction) {
  const [lat, lng] = attraction.coordinates;
  const verifiedAt = verifiedTimestamp(attraction.lastVerifiedAt);
  const translation = ATTRACTION_TRANSLATIONS[attraction.id];
  return {
    id: attraction.id,
    nameKey: catalogNameKey(attraction.id),
    name: attraction.name,
    descriptionKey: catalogDescriptionKey(attraction.id),
    description: buildDescription(attraction),
    category: mapCategory(attraction),
    rating: attraction.rating,
    price: formatPrice(attraction.entryFee),
    duration: attraction.estimatedTime,
    image: attraction.image,
    lat,
    lng,
    city: attraction.city,
    region: attraction.region,
    sourceCategory: attraction.category,
    entryFee: attraction.entryFee,
    workingHours: attraction.workingHours ?? null,
    bestSeason: attraction.bestSeason ?? null,
    nameRu: attraction.name,
    nameEn: attraction.nameEn,
    nameBe: translation?.nameBe ?? attraction.name,
    nameZh: translation?.nameZh ?? attraction.name,
    descriptionRu: buildDescription(attraction),
    descriptionEn: attraction.descriptionEn,
    descriptionBe: translation?.descriptionBe ?? buildDescription(attraction),
    descriptionZh: translation?.descriptionZh ?? buildDescription(attraction),
    localeFallbacks: translation ? [] : ["be", "zh"],
    sourceReference: `canonical-seed:batch-${attraction.sourceBatch ?? "unknown"}:index-${attraction.sourceIndex ?? attraction.id}`,
    sourceVerifiedAt: verifiedAt,
    lastVerifiedAt: verifiedAt,
    durationMinutes: estimatedDurationMinutes(attraction.estimatedTime),
    photoSourceUrl: attraction.sourceImageUrl ?? null,
    photoAttribution: [attraction.imageTitle, attraction.imageSource].filter(Boolean).join(" — ") || null,
    entryFeeSourceReference: attraction.entryFee == null
      ? null
      : `canonical-seed:batch-${attraction.sourceBatch ?? "unknown"}:index-${attraction.sourceIndex ?? attraction.id}`,
  };
}

/**
 * Adds the bundled places that the database does not have. A stored place belongs
 * to the catalog editors, so a changed text, price or point of a bundled place is
 * released as a migration. Only rows older than migration 035 are filled once:
 * they have no source reference yet.
 */
export async function seedLocationCatalog(): Promise<void> {
  const rows = TOP_BELARUS_ATTRACTIONS.map(toRow);
  let added = 0;

  for (const row of rows) {
    const stored = await query<{ id: string }>(
      `INSERT INTO location_catalog (
         id, name_key, name, description_key, description, category, rating,
         price, duration, image, lat, lng, is_active,
         city, region, source_category, entry_fee, working_hours, best_season,
         name_ru, name_en, name_be, name_zh,
         content_status, source_reference, source_verified_at, last_verified_at,
         geocoding_source, description_ru, description_en, description_be, description_zh,
         locale_fallbacks, duration_minutes, duration_source, duration_verified_at,
         photo_source_url, photo_attribution, photo_approved, rag_status,
         entry_fee_source_reference
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,
         $13,$14,$15,$16,$17,$18,$19,$20,$21,$22,
         'published',$23,$24,$25,'canonical-editorial-snapshot',$26,$27,$28,$29,
         $30::text[],$31,'canonical-editorial-snapshot',$32,$33,$34,false,'pending',$35
       )
       ON CONFLICT (id) DO UPDATE SET
         name_key = EXCLUDED.name_key,
         name = EXCLUDED.name,
         description_key = EXCLUDED.description_key,
         description = EXCLUDED.description,
         category = EXCLUDED.category,
         rating = EXCLUDED.rating,
         price = EXCLUDED.price,
         duration = EXCLUDED.duration,
         image = EXCLUDED.image,
         lat = EXCLUDED.lat,
         lng = EXCLUDED.lng,
         is_active = true,
         city = EXCLUDED.city,
         region = EXCLUDED.region,
         source_category = EXCLUDED.source_category,
         entry_fee = EXCLUDED.entry_fee,
         working_hours = EXCLUDED.working_hours,
         best_season = EXCLUDED.best_season,
         name_ru = EXCLUDED.name_ru,
         name_en = EXCLUDED.name_en,
         name_be = EXCLUDED.name_be,
         name_zh = EXCLUDED.name_zh,
         content_status = 'published',
         source_reference = EXCLUDED.source_reference,
         source_verified_at = EXCLUDED.source_verified_at,
         last_verified_at = EXCLUDED.last_verified_at,
         geocoding_source = EXCLUDED.geocoding_source,
         description_ru = EXCLUDED.description_ru,
         description_en = EXCLUDED.description_en,
         description_be = EXCLUDED.description_be,
         description_zh = EXCLUDED.description_zh,
         locale_fallbacks = EXCLUDED.locale_fallbacks,
         duration_minutes = EXCLUDED.duration_minutes,
         duration_source = EXCLUDED.duration_source,
         duration_verified_at = EXCLUDED.duration_verified_at,
         photo_source_url = CASE
           WHEN location_catalog.photo_approved THEN location_catalog.photo_source_url
           ELSE EXCLUDED.photo_source_url
         END,
         photo_attribution = CASE
           WHEN location_catalog.photo_approved THEN location_catalog.photo_attribution
           ELSE EXCLUDED.photo_attribution
         END,
         rag_status = 'pending',
         rag_indexed_at = NULL,
         entry_fee_source_reference = EXCLUDED.entry_fee_source_reference
       WHERE location_catalog.source_reference IS NULL
         AND location_catalog.moderated_at IS NULL
         AND (location_catalog.source_url IS NULL OR btrim(location_catalog.source_url) = '')
       RETURNING id`,
      [
        row.id,
        row.nameKey,
        row.name,
        row.descriptionKey,
        row.description,
        row.category,
        row.rating,
        row.price,
        row.duration,
        row.image,
        row.lat,
        row.lng,
        row.city,
        row.region,
        row.sourceCategory,
        row.entryFee,
        row.workingHours,
        row.bestSeason,
        row.nameRu,
        row.nameEn,
        row.nameBe,
        row.nameZh,
        row.sourceReference,
        row.sourceVerifiedAt,
        row.lastVerifiedAt,
        row.descriptionRu,
        row.descriptionEn,
        row.descriptionBe,
        row.descriptionZh,
        row.localeFallbacks,
        row.durationMinutes,
        row.sourceVerifiedAt,
        row.photoSourceUrl,
        row.photoAttribution,
        row.entryFeeSourceReference,
      ]
    );
    added += stored.length;
  }

  // Earlier releases copied the Russian text over the be and zh translations at
  // every start. Only such an exact copy is replaced, never a text of an editor.
  await query(
    `UPDATE location_catalog lc
     SET name_be = CASE WHEN lc.name_be = t.name_ru THEN t.name_be ELSE lc.name_be END,
         name_zh = CASE WHEN lc.name_zh = t.name_ru THEN t.name_zh ELSE lc.name_zh END,
         description_be = CASE WHEN lc.description_be = t.description_ru THEN t.description_be ELSE lc.description_be END,
         description_zh = CASE WHEN lc.description_zh = t.description_ru THEN t.description_zh ELSE lc.description_zh END,
         locale_fallbacks = array_remove(array_remove(lc.locale_fallbacks, 'be'), 'zh')
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
       AS t(id, name_ru, description_ru, name_be, name_zh, description_be, description_zh)
     WHERE lc.id = t.id
       AND ((lc.name_be = t.name_ru AND t.name_be <> t.name_ru)
         OR (lc.name_zh = t.name_ru AND t.name_zh <> t.name_ru)
         OR lc.description_be = t.description_ru
         OR lc.description_zh = t.description_ru)`,
    (["id", "nameRu", "descriptionRu", "nameBe", "nameZh", "descriptionBe", "descriptionZh"] as const)
      .map((field) => rows.filter((row) => row.id in ATTRACTION_TRANSLATIONS).map((row) => row[field])),
  );

  // Names of the other places that were also in the first route planner.
  await query(
    `UPDATE location_catalog lc
     SET name_be = COALESCE(legacy.names->>'be', lc.name_be),
         name_zh = COALESCE(legacy.names->>'zh', lc.name_zh),
         description_be = CASE WHEN lc.description_ru = legacy.descriptions->>'ru'
           THEN legacy.descriptions->>'be' ELSE lc.description_be END,
         description_zh = CASE WHEN lc.description_ru = legacy.descriptions->>'ru'
           THEN legacy.descriptions->>'zh' ELSE lc.description_zh END
     FROM legacy_attractions legacy
     WHERE legacy.id = lc.id
       AND lc.id = ANY($1::text[])
       AND lc.name_ru = legacy.names->>'ru'
       AND lc.name_be = lc.name_ru
       AND lc.name_zh = lc.name_ru`,
    [rows.map((row) => row.id)]
  );

  const activeIds = TOP_BELARUS_ATTRACTIONS.map((a) => a.id);

  // Only retire the explicitly known demo slugs. Unrelated rows and rows an
  // administrator has moderated are preserved.
  await query(
    `UPDATE location_catalog SET is_active = false
     WHERE id = ANY($1::text[]) AND NOT (id = ANY($2::text[])) AND is_active AND moderated_at IS NULL`,
    [[...LEGACY_DEMO_IDS], activeIds]
  );

  console.log(`[seed] location catalog: ${added} of ${activeIds.length} bundled places added`);
}
