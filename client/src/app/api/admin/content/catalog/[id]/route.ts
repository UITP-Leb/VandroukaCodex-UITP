import { isIP } from "node:net";
import { NextRequest } from "next/server";
import { z } from "zod";

import { reindexCatalogPlace } from "@/admin/catalogRag";
import { catalogChangeProblem } from "@/admin/catalogTaxonomy";
import { ROLE_SETS } from "@/admin/rolePolicy";
import { AdminHttpError, adminErrorResponse, requireAdmin, withTransaction, writeAdminAudit } from "@/admin/server";

const allowedLicenses = new Set([
  "cc0", "cc0-1.0", "cc-by-2.0", "cc-by-3.0", "cc-by-4.0",
  "cc-by-sa-2.0", "cc-by-sa-3.0", "cc-by-sa-4.0", "public-domain", "pexels-license", "proprietary-approved",
]);

function normalizedLicense(value: string): string {
  return value.trim().toLowerCase().replace(/[ _]+/g, "-");
}

function isObviousPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (isIP(host) === 6) return host === "::" || host === "::1" || /^(fc|fd|fe[89ab]|ff)/.test(host);
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a! >= 224 ||
    (a === 100 && b! >= 64 && b! <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 168);
}

function safeExternalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !isObviousPrivateHost(url.hostname);
  } catch {
    return false;
  }
}

const nullableUrl = z.string().trim().max(1000).refine(safeExternalUrl, "Некорректный или небезопасный URL").nullable();
const nullableDate = z.string().datetime({ offset: true }).nullable();

// catalogChangeProblem checks these against the stored place.
const storedTag = z.string().trim().min(1).max(120);

const schema = z.object({
  name: z.string().trim().min(2).max(200).optional(),
  nameRu: z.string().trim().max(200).nullable().optional(),
  nameEn: z.string().trim().max(200).nullable().optional(),
  nameBe: z.string().trim().max(200).nullable().optional(),
  nameZh: z.string().trim().max(200).nullable().optional(),
  description: z.string().trim().min(10).max(5000).optional(),
  descriptionRu: z.string().trim().max(5000).nullable().optional(),
  descriptionEn: z.string().trim().max(5000).nullable().optional(),
  descriptionBe: z.string().trim().max(5000).nullable().optional(),
  descriptionZh: z.string().trim().max(5000).nullable().optional(),
  localeFallbacks: z.array(z.enum(["ru", "en", "be", "zh"])).max(4).optional(),
  category: z.string().trim().min(1).max(120).optional(),
  sourceCategory: z.string().trim().max(120).nullable().optional(),
  city: z.string().trim().max(500).nullable().optional(),
  region: z.string().trim().max(500).nullable().optional(),
  address: z.string().trim().max(500).nullable().optional(),
  geocodingSource: z.string().trim().max(300).nullable().optional(),
  themeTags: z.array(storedTag).max(100).optional(),
  aliases: z.array(z.string().trim().min(1).max(200)).max(40).optional(),
  unescoStatus: z.enum(["world-heritage", "tentative", "intangible"]).nullable().optional(),
  protectedAreaTags: z.array(storedTag).max(100).optional(),
  alesyaEnabled: z.boolean().optional(),
  rating: z.number().min(0).max(5).optional(),
  ratingSourceUrl: nullableUrl.optional(),
  ratingScale: z.number().positive().max(100).nullable().optional(),
  ratingCount: z.number().int().min(0).nullable().optional(),
  ratingVerifiedAt: nullableDate.optional(),
  price: z.string().trim().max(120).optional(),
  entryFee: z.number().min(0).max(1_000_000).nullable().optional(),
  entryFeeUsd: z.number().min(0).max(1_000_000).nullable().optional(),
  entryFeeEur: z.number().min(0).max(1_000_000).nullable().optional(),
  entryFeeCny: z.number().min(0).max(1_000_000).nullable().optional(),
  entryFeeSourceUrl: nullableUrl.optional(),
  entryFeeSourceReference: z.string().trim().max(500).nullable().optional(),
  entryFeeVerifiedAt: nullableDate.optional(),
  duration: z.string().trim().max(120).optional(),
  durationMinutes: z.number().int().min(1).max(10080).nullable().optional(),
  durationMaxMinutes: z.number().int().min(1).max(10080).nullable().optional(),
  durationSource: z.string().trim().max(300).nullable().optional(),
  durationVerifiedAt: nullableDate.optional(),
  workingHours: z.string().trim().max(500).nullable().optional(),
  workingHoursSourceUrl: nullableUrl.optional(),
  workingHoursSourceReference: z.string().trim().max(500).nullable().optional(),
  workingHoursVerifiedAt: nullableDate.optional(),
  image: z.union([z.literal(""), z.string().trim().max(1000).refine(safeExternalUrl, "Некорректный или небезопасный URL изображения")]).optional(),
  photoSourceUrl: nullableUrl.optional(),
  photoAttribution: z.string().trim().max(500).nullable().optional(),
  photoLicenseCode: z.string().trim().max(80).nullable().refine((value) => value == null || allowedLicenses.has(normalizedLicense(value)), "Лицензия изображения не разрешена").optional(),
  photoLicenseUrl: nullableUrl.optional(),
  photoVerifiedAt: nullableDate.optional(),
  photoApproved: z.boolean().optional(),
  sourceUrl: nullableUrl.optional(),
  sourceReference: z.string().trim().max(500).nullable().optional(),
  sourceFetchedAt: nullableDate.optional(),
  sourceVerifiedAt: nullableDate.optional(),
  lastVerifiedAt: nullableDate.optional(),
  staleAfter: nullableDate.optional(),
  contentStatus: z.enum(["draft", "pending", "published", "rejected", "archived"]).optional(),
  lat: z.number().min(51.2, "Широта должна быть в границах Беларуси").max(56.3, "Широта должна быть в границах Беларуси").optional(),
  lng: z.number().min(23.1, "Долгота должна быть в границах Беларуси").max(32.8, "Долгота должна быть в границах Беларуси").optional(),
  isActive: z.boolean().optional(),
}).superRefine((value, context) => {
  if (value.photoApproved && (!value.photoSourceUrl || !value.photoAttribution || !value.photoLicenseCode || !value.photoVerifiedAt)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Для публикации фото нужны источник, авторство, лицензия и дата проверки" });
  }
  if (value.durationMinutes != null && value.durationMaxMinutes != null && value.durationMaxMinutes < value.durationMinutes) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Окончание длительности не может быть раньше начала" });
  }
  if (value.contentStatus === "published" && value.sourceUrl === null && !value.sourceReference) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Для публикации нужен URL или внутренний идентификатор источника" });
  }
}).refine((value) => Object.keys(value).length > 0, "Нет изменений");

const fieldMap = {
  name: "name", nameRu: "name_ru", nameEn: "name_en", nameBe: "name_be", nameZh: "name_zh",
  description: "description", descriptionRu: "description_ru", descriptionEn: "description_en",
  descriptionBe: "description_be", descriptionZh: "description_zh", localeFallbacks: "locale_fallbacks",
  category: "category", sourceCategory: "source_category", city: "city", region: "region",
  address: "address", geocodingSource: "geocoding_source",
  themeTags: "theme_tags", aliases: "aliases", unescoStatus: "unesco_status", protectedAreaTags: "protected_area_tags", alesyaEnabled: "alesya_enabled",
  rating: "rating", ratingSourceUrl: "rating_source_url", ratingScale: "rating_scale", ratingCount: "rating_count",
  ratingVerifiedAt: "rating_verified_at", price: "price", entryFee: "entry_fee", entryFeeUsd: "entry_fee_usd", entryFeeEur: "entry_fee_eur", entryFeeCny: "entry_fee_cny", entryFeeSourceUrl: "entry_fee_source_url",
  entryFeeSourceReference: "entry_fee_source_reference", entryFeeVerifiedAt: "entry_fee_verified_at", duration: "duration",
  durationMinutes: "duration_minutes", durationMaxMinutes: "duration_max_minutes", durationSource: "duration_source", durationVerifiedAt: "duration_verified_at",
  workingHours: "working_hours", workingHoursSourceUrl: "working_hours_source_url",
  workingHoursSourceReference: "working_hours_source_reference", workingHoursVerifiedAt: "working_hours_verified_at",
  image: "image", photoSourceUrl: "photo_source_url", photoAttribution: "photo_attribution", photoLicenseCode: "photo_license_code",
  photoLicenseUrl: "photo_license_url", photoVerifiedAt: "photo_verified_at", photoApproved: "photo_approved",
  sourceUrl: "source_url", sourceReference: "source_reference", sourceFetchedAt: "source_fetched_at",
  sourceVerifiedAt: "source_verified_at",
  lastVerifiedAt: "last_verified_at", staleAfter: "stale_after", contentStatus: "content_status", lat: "lat", lng: "lng",
  isActive: "is_active",
} as const;

const PHOTO_RIGHTS_COLUMNS = [
  "photo_source_url", "photo_attribution", "photo_license_code", "photo_license_url", "photo_verified_at", "photo_approved",
] as const;

function comparableRight(column: string, value: unknown): string {
  if (value === null || value === undefined) return "";
  return column === "photo_verified_at" ? new Date(value as string | Date).toISOString() : String(value);
}

const PUBLICATION_REQUIREMENTS = {
  source: "Для публикации нужен URL или внутренний идентификатор источника",
  coordinates: "Публичное туристическое место должно находиться в границах Беларуси",
  photo: "Перед публикацией выберите и подтвердите фотографию с проверенными правами",
} as const;

/** What a place still lacks before publication: keys of the texts above and codes of empty languages. */
function publicationGaps(row: Record<string, unknown>): string[] {
  const gaps: string[] = [];
  if (!row.source_url && !row.source_reference) gaps.push("source");
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 51.2 || lat > 56.3 || lng < 23.1 || lng > 32.8) gaps.push("coordinates");
  if (!row.photo_approved || typeof row.image !== "string" || !row.image.trim()) gaps.push("photo");
  const fallbacks = new Set(Array.isArray(row.locale_fallbacks) ? row.locale_fallbacks : []);
  const texts = {
    ru: [row.name_ru || row.name, row.description_ru || row.description],
    en: [row.name_en, row.description_en],
    be: [row.name_be, row.description_be],
    zh: [row.name_zh, row.description_zh],
  };
  for (const [locale, [name, description]] of Object.entries(texts)) {
    if ((!name || !description) && !fallbacks.has(locale)) gaps.push(locale);
  }
  return gaps;
}

function validateMergedCatalogRow(row: Record<string, unknown>, before: Record<string, unknown>) {
  if (row.content_status === "published") {
    // Imported places are on the site without an approved photo. An edit of such a
    // place publishes nothing new, so it is refused only for what the edit itself breaks.
    const known = before.content_status === "published" && before.is_active ? publicationGaps(before) : [];
    const gaps = publicationGaps(row).filter((gap) => !known.includes(gap));
    for (const [key, text] of Object.entries(PUBLICATION_REQUIREMENTS)) {
      if (gaps.includes(key)) throw new AdminHttpError(400, text);
    }
    if (gaps.length > 0) throw new AdminHttpError(400, `Не заполнены локали и не указан fallback: ${gaps.join(", ")}`);
  }
  if (row.photo_approved) {
    if (
      typeof row.photo_source_url !== "string" || !safeExternalUrl(row.photo_source_url) ||
      typeof row.photo_attribution !== "string" || !row.photo_attribution.trim() ||
      typeof row.photo_license_code !== "string" || !allowedLicenses.has(normalizedLicense(row.photo_license_code)) ||
      !row.photo_verified_at
    ) {
      throw new AdminHttpError(400, "Для публикации фото нужны безопасный источник, авторство, лицензия и дата проверки");
    }
  }

}

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(req.headers, ROLE_SETS.content);
    const body = schema.parse(await req.json());
    const { id } = await context.params;
    const row = await withTransaction(async (client) => {
      const before = await client.query("SELECT * FROM public.location_catalog WHERE id=$1 FOR UPDATE", [id]);
      if (!before.rows[0]) throw new AdminHttpError(404, "Место не найдено");
      const problem = catalogChangeProblem(body, before.rows[0]);
      if (problem) throw new AdminHttpError(400, problem);

      const values: unknown[] = [];
      const assignments: string[] = [];
      const merged = { ...before.rows[0] } as Record<string, unknown>;
      for (const [key, column] of Object.entries(fieldMap)) {
        if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
        const value = body[key as keyof typeof body];
        merged[column] = value;
        values.push(value);
        assignments.push(`${column}=$${values.length}`);
      }
      // Theme is the source of truth for visible UNESCO status; old rows may carry stale status.
      if (Object.prototype.hasOwnProperty.call(body, "themeTags") || Object.prototype.hasOwnProperty.call(body, "unescoStatus")) {
        const tags = Array.isArray(merged.theme_tags) ? merged.theme_tags : [];
        const statusToTag: Record<string, string> = {
          intangible: "unesco-intangible", tentative: "unesco-tentative", "world-heritage": "unesco-world-heritage",
        };
        const status = String(merged.unesco_status ?? "");
        const normalizedStatus = status && tags.includes(statusToTag[status]) ? status : null;
        merged.unesco_status = normalizedStatus;
        const pos = assignments.indexOf(assignments.find((item) => item.startsWith("unesco_status=")) ?? "");
        if (pos >= 0) values[pos] = normalizedStatus;
        else { values.push(normalizedStatus); assignments.push(`unesco_status=$${values.length}`); }
      }
      if (merged.duration_minutes != null && merged.duration_max_minutes != null && Number(merged.duration_max_minutes) < Number(merged.duration_minutes)) {
        throw new AdminHttpError(400, "Окончание длительности раньше начала");
      }
      validateMergedCatalogRow(merged, before.rows[0]);
      // The editor sends the whole card back. The stored photo has its own copy of the
      // rights, which may be the only one, so only a real change is written to it.
      const photoRightsTouched = PHOTO_RIGHTS_COLUMNS.some((column) =>
        comparableRight(column, merged[column]) !== comparableRight(column, before.rows[0][column]));
      const taxonomyTouched = ["themeTags", "aliases", "unescoStatus", "protectedAreaTags", "alesyaEnabled"]
        .some((key) => Object.prototype.hasOwnProperty.call(body, key));
      if (taxonomyTouched) assignments.push("taxonomy_verified_at=now()", "catalog_version=2");
      values.push(admin.email, id);
      assignments.push(`moderated_by=$${values.length - 1}`, "moderated_at=now()", "rag_status='pending'", "rag_indexed_at=NULL");
      const updated = await client.query(
        `UPDATE public.location_catalog SET ${assignments.join(", ")} WHERE id=$${values.length} RETURNING *`,
        values,
      );
      if (photoRightsTouched) {
        await client.query(
          `UPDATE public.location_catalog_photos SET
             attribution=$1, license_code=$2, license_url=$3, source_page_url=$4,
             verified_at=$5, is_approved=$6, updated_at=now()
           WHERE catalog_id=$7`,
          [
            merged.photo_attribution ?? null,
            merged.photo_license_code ?? null,
            merged.photo_license_url ?? null,
            merged.photo_source_url ?? null,
            merged.photo_verified_at ?? null,
            Boolean(merged.photo_approved),
            id,
          ],
        );
      }
      await writeAdminAudit(client, admin, "catalog.update", "location_catalog", id, before.rows[0], updated.rows[0]);
      return updated.rows[0];
    });

    const { rag, state } = await reindexCatalogPlace(id);
    return Response.json({ ok: true, row: { ...row, ...state }, rag });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
