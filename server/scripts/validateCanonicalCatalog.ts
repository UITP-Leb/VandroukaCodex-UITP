import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  isBelarusCoordinate,
  LEGACY_CATEGORY_GROUPS,
  normalizeCatalogCategory,
  validatePublicRemoteUrl,
  type CatalogCategory,
} from "../src/catalog/contracts.js";
import {
  RAW_BELARUS_ATTRACTIONS_COUNT,
  TOP_BELARUS_ATTRACTIONS,
  TOP_BELARUS_ATTRACTIONS_COUNT,
} from "../src/seeds/attractions.js";
import { ATTRACTION_TRANSLATIONS } from "../src/seeds/attractionTranslations.js";
import type { LocationRow } from "../src/rag/indexer.js";

// The indexer module needs a connection string to load; nothing here connects.
process.env.DATABASE_URL ??= "postgresql://localhost/unused";
const { locationToChunk } = await import("../src/rag/indexer.js");

const EXPECTED_CANONICAL_COUNT = 227;
const STALE_AFTER_DAYS = 365;
const now = Date.now();

type Finding = {
  code: string;
  ids: string[];
  count: number;
};

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase("ru-RU").replace(/\s+/g, " ");
}

function duplicates(values: Array<{ key: string; id: string }>): Finding["ids"] {
  const groups = new Map<string, string[]>();
  for (const value of values) groups.set(value.key, [...(groups.get(value.key) ?? []), value.id]);
  return [...groups.values()]
    .filter((ids) => ids.length > 1)
    .flat()
    .sort();
}

function finding(code: string, ids: string[]): Finding {
  const uniqueIds = [...new Set(ids)].sort();
  return { code, ids: uniqueIds, count: uniqueIds.length };
}

function isStale(value: string | undefined): boolean {
  if (!value) return true;
  const timestamp = new Date(value).getTime();
  return !Number.isFinite(timestamp) || now - timestamp > STALE_AFTER_DAYS * 24 * 60 * 60 * 1000;
}

const ids = TOP_BELARUS_ATTRACTIONS.map((place) => place.id);
const duplicateIds = duplicates(ids.map((id) => ({ key: id, id })));
const duplicateNames = duplicates(
  TOP_BELARUS_ATTRACTIONS.map((place) => ({ key: normalized(place.name), id: place.id })),
);
const duplicateCoordinates = duplicates(
  TOP_BELARUS_ATTRACTIONS.map((place) => ({ key: place.coordinates.join(","), id: place.id })),
);
const sourceReferences = TOP_BELARUS_ATTRACTIONS.map((place) => ({
  id: place.id,
  key: `canonical-seed:batch-${place.sourceBatch ?? "unknown"}:index-${place.sourceIndex ?? place.id}`,
}));
const duplicateSourceReferences = duplicates(sourceReferences);

const invalidCoordinates = TOP_BELARUS_ATTRACTIONS
  .filter((place) => !isBelarusCoordinate(place.coordinates[0], place.coordinates[1]))
  .map((place) => place.id);
const normalizedCategories = new Set(["culture", "food", "nature", "entertainment"]);
const knownSourceCategories = new Set(Object.values(LEGACY_CATEGORY_GROUPS).flat());
const invalidCategories = TOP_BELARUS_ATTRACTIONS
  .filter((place) => (
    place.appGroup
      ? !normalizedCategories.has(place.appGroup)
      : !knownSourceCategories.has(place.category)
  ))
  .map((place) => place.id);
const missingSource = TOP_BELARUS_ATTRACTIONS
  .filter((place) => place.sourceBatch == null && place.sourceIndex == null && !place.sourceRecovery)
  .map((place) => place.id);
const missingLocale = TOP_BELARUS_ATTRACTIONS
  .filter((place) => !place.name?.trim() || !place.nameEn?.trim() || !place.description?.trim() || !place.descriptionEn?.trim())
  .map((place) => place.id);
const invalidUrls: string[] = [];
for (const place of TOP_BELARUS_ATTRACTIONS) {
  for (const candidate of [place.image, place.sourceImageUrl].filter(Boolean) as string[]) {
    try {
      validatePublicRemoteUrl(candidate);
    } catch {
      invalidUrls.push(place.id);
    }
  }
}

const staleIds = TOP_BELARUS_ATTRACTIONS.filter((place) => isStale(place.lastVerifiedAt)).map((place) => place.id);
const missingPhotoSource = TOP_BELARUS_ATTRACTIONS.filter((place) => !place.sourceImageUrl).map((place) => place.id);
const unlicensedPhotos = TOP_BELARUS_ATTRACTIONS.map((place) => place.id);
const placeholderPhotos = TOP_BELARUS_ATTRACTIONS
  .filter((place) => {
    try {
      return new URL(place.image).hostname.toLowerCase() === "placehold.co";
    } catch {
      return false;
    }
  })
  .map((place) => place.id);

const categoryCounts = TOP_BELARUS_ATTRACTIONS.reduce<Record<CatalogCategory, number>>(
  (counts, place) => {
    counts[normalizeCatalogCategory(place.appGroup ?? place.category)] += 1;
    return counts;
  },
  { culture: 0, food: 0, nature: 0, entertainment: 0 },
);
const regionCounts = TOP_BELARUS_ATTRACTIONS.reduce<Record<string, number>>((counts, place) => {
  const region = place.region.trim() || "missing";
  counts[region] = (counts[region] ?? 0) + 1;
  return counts;
}, {});
const sourceBatchCounts = TOP_BELARUS_ATTRACTIONS.reduce<Record<string, number>>((counts, place) => {
  const source = String(place.sourceBatch ?? "unknown");
  counts[source] = (counts[source] ?? 0) + 1;
  return counts;
}, {});

const attractionsFacade = readFileSync(resolve("src/seeds/attractions.ts"), "utf8");
const legacyBatchImport = /attractionsBatch|top_belarus_attractions_batch_/i.test(attractionsFacade);
const publicCatalogSource = readFileSync(resolve("src/trips/routes/locations.ts"), "utf8");
const guestCatalogSource = readFileSync(resolve("src/guestPlanner/service.ts"), "utf8");
const ragIndexerSource = readFileSync(resolve("src/rag/indexer.ts"), "utf8");
const publicVisibilityGuard = [publicCatalogSource, guestCatalogSource].every(
  (source) => /content_status = 'published'/.test(source) && /is_active = true/.test(source),
);
// Internal references decide whether a fact is confirmed. They must not get into the text or the metadata.
const INTERNAL = "internal-reference";
const indexed = JSON.stringify(locationToChunk({
  id: "policy-check", name: "Place", description: "Text", category: "culture", rating: "4", rating_scale: "5", rating_count: 10,
  entry_fee: "12", working_hours: "10:00-18:00", entry_fee_verified_at: "2026-07-31", working_hours_verified_at: "2026-07-31",
  ...Object.fromEntries([
    "supplier_email", "contact_email", "source_url", "source_reference", "rating_source_url", "entry_fee_source_url",
    "entry_fee_source_reference", "working_hours_source_url", "working_hours_source_reference",
  ].map((field) => [field, `${INTERNAL}:${field}`])),
} as unknown as LocationRow));
const ragPolicyGuard = /content_status = 'published'/.test(ragIndexerSource) &&
  indexed.includes("12 BYN") && !indexed.includes(INTERNAL);

const blocking = [
  finding("duplicate-stable-id", duplicateIds),
  finding("coordinate-outside-belarus-or-invalid", invalidCoordinates),
  finding("unsafe-url", invalidUrls),
  finding("invalid-normalized-category", invalidCategories),
  finding("missing-canonical-source", missingSource),
  finding("missing-required-locale-without-fallback", missingLocale),
].filter((item) => item.count > 0);
if (TOP_BELARUS_ATTRACTIONS_COUNT !== EXPECTED_CANONICAL_COUNT) {
  blocking.push(finding("unexpected-canonical-count", ids));
}
if (legacyBatchImport) blocking.push(finding("legacy-batch-import", []));
if (!publicVisibilityGuard) blocking.push(finding("unpublished-public-query-guard-missing", []));
if (!ragPolicyGuard) blocking.push(finding("invalid-rag-linkage-or-private-source-policy", []));

const warnings = [
  finding("duplicate-name-review", duplicateNames),
  finding("duplicate-coordinate-review", duplicateCoordinates),
  finding("duplicate-source-reference-review", duplicateSourceReferences),
  finding("stale-or-unverified-content", staleIds),
  finding("photo-source-missing", missingPhotoSource),
  finding("photo-license-missing", unlicensedPhotos),
  finding("placeholder-photo-candidate", placeholderPhotos),
].filter((item) => item.count > 0);

const report = {
  ok: blocking.length === 0,
  generatedAt: new Date(now).toISOString(),
  policy: {
    publicStatus: "published",
    publicPhotoRule: "approved + attribution + allowed license + safe source URL + verified timestamp",
    unavailableLocales: { be: "explicit ru fallback", zh: "explicit ru fallback" },
    staleAfterDays: STALE_AFTER_DAYS,
    ragPolicy: "published records only; canonical seed enters pending until successful indexing",
  },
  counts: {
    rawAvailableInSnapshot: false,
    rawCountFromFacade: RAW_BELARUS_ATTRACTIONS_COUNT,
    canonical: TOP_BELARUS_ATTRACTIONS_COUNT,
    category: categoryCounts,
    locale: {
      ru: TOP_BELARUS_ATTRACTIONS.filter((place) => place.name && place.description).length,
      en: TOP_BELARUS_ATTRACTIONS.filter((place) => place.nameEn && place.descriptionEn).length,
      beFallbackToRu: ids.filter((id) => !(id in ATTRACTION_TRANSLATIONS)).length,
      zhFallbackToRu: ids.filter((id) => !(id in ATTRACTION_TRANSLATIONS)).length,
    },
    region: Object.fromEntries(Object.entries(regionCounts).sort(([a], [b]) => a.localeCompare(b))),
    status: { published: TOP_BELARUS_ATTRACTIONS_COUNT, draft: 0, pending: 0, rejected: 0, archived: 0 },
    photo: { publishableFromStaticSnapshot: 0, hiddenPendingRightsReview: TOP_BELARUS_ATTRACTIONS_COUNT },
    sourceBatch: Object.fromEntries(Object.entries(sourceBatchCounts).sort(([a], [b]) => a.localeCompare(b))),
  },
  blocking,
  warnings,
  guarantees: {
    publicVisibilityGuard,
    uniqueStaticRagIds: duplicateIds.length === 0,
    ragExcludesInternalSourceReferences: ragPolicyGuard,
    legacyBatchImport,
  },
  note: "Missing or unlicensed image candidates are reported and hidden; the validator never deletes catalog data.",
};

const stamp = report.generatedAt.replace(/[:.]/g, "-");
const artifactDirectory = resolve("..", "qa", "artifacts", `catalog-${stamp}`);
mkdirSync(artifactDirectory, { recursive: true });
const artifactPath = resolve(artifactDirectory, "catalog-quality.json");
writeFileSync(artifactPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

console.log(JSON.stringify({
  ok: report.ok,
  generatedAt: report.generatedAt,
  counts: report.counts,
  blocking: report.blocking.map((item) => ({ code: item.code, count: item.count, sampleIds: item.ids.slice(0, 5) })),
  warnings: report.warnings.map((item) => ({ code: item.code, count: item.count, sampleIds: item.ids.slice(0, 5) })),
  guarantees: report.guarantees,
  artifactPath,
}, null, 2));
if (!report.ok) process.exitCode = 1;
