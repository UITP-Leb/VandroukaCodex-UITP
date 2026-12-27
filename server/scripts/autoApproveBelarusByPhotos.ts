import "../src/env.js";
import { query } from "../src/db.js";
import { approvePhotoCandidate, searchAndStorePhotoCandidates } from "../src/catalog/photoCandidates.js";
import { isConfidentPhotoCandidate } from "../src/catalog/photoIdentity.js";
import { hiddenByEditorSql } from "../src/catalog/contracts.js";

const apply = process.argv.includes("--apply");
const requireAll = process.argv.includes("--require-all");
const limitArg = process.argv.find((arg) => arg.startsWith("--limit="))?.split("=")[1];
const limit = Math.max(1, Math.min(250, Number.parseInt(limitArg || "250", 10) || 250));

type Row = { id: string; name: string; city: string | null; aliases: string[] | null };
const rows = await query<Row>(
  `SELECT DISTINCT lc.id,lc.name,lc.city,lc.aliases,
          (lc.content_status='published' AND lc.is_active) AS published_active
   FROM public.location_catalog lc
   JOIN public.location_catalog_sources lcs ON lcs.catalog_id=lc.id
   LEFT JOIN public.location_catalog_photos lcp ON lcp.catalog_id=lc.id
   WHERE lcs.metadata_json->>'sourceRegistry'='belarus-by-v2'
     AND NOT ${hiddenByEditorSql("lc")}
     AND (
       lcp.catalog_id IS NULL OR lcp.is_approved=false OR lcp.attribution IS NULL OR btrim(lcp.attribution)='' OR
       lcp.license_code IS NULL OR btrim(lcp.license_code)='' OR lcp.source_page_url IS NULL OR
       btrim(lcp.source_page_url)='' OR lcp.verified_at IS NULL OR lcp.webp IS NULL OR
       ((lcp.width < 1200 OR lcp.height < 675) AND NOT (
         lcs.metadata_json->>'registryKey'='struve-ossownitza'
         AND lcp.width = 920 AND lcp.height = 609
         AND lower(regexp_replace(btrim(lcp.license_code), '[ _]+', '-', 'g'))='proprietary-approved'
         AND lcp.source_url='https://whc.unesco.org/uploads/nominations/1187.pdf'
         AND lcp.source_page_url='https://whc.unesco.org/uploads/nominations/1187.pdf'
       ))
     )
   ORDER BY published_active DESC,lc.name ASC,lc.id ASC
   LIMIT $1`,
  [limit],
);

const report: Array<Record<string, unknown>> = [];
let approved = 0;
for (let index = 0; index < rows.length; index += 1) {
  const row = rows[index]!;
  try {
    const result = await searchAndStorePhotoCandidates(row.id, { providers: ["wikimedia"], perProvider: 20 });
    const candidate = result.candidates.find((item) => item.status !== "rejected" && isConfidentPhotoCandidate(row, item));
    if (!candidate?.id) {
      report.push({ id: row.id, name: row.name, status: "needs-photo-review", candidates: result.candidates.length, warnings: result.warnings });
      continue;
    }
    if (apply) {
      await approvePhotoCandidate(row.id, candidate.id);
      approved += 1;
    }
    report.push({
      id: row.id,
      name: row.name,
      status: apply ? "approved" : "would-approve",
      candidateId: candidate.id,
      candidateTitle: candidate.title,
      score: candidate.score,
      license: candidate.licenseCode,
      sourcePage: candidate.sourcePageUrl,
    });
  } catch (error) {
    report.push({ id: row.id, name: row.name, status: "error", error: error instanceof Error ? error.message : String(error) });
  }
  if (index + 1 < rows.length) await new Promise((resolve) => setTimeout(resolve, 3000));
}

const unresolved = report.filter((item) => item.status === "needs-photo-review" || item.status === "error");
const remainingRows = await query<{ count: string | number }>(
  `SELECT COUNT(DISTINCT lc.id)::int AS count
     FROM public.location_catalog lc
     JOIN public.location_catalog_sources lcs ON lcs.catalog_id=lc.id
     LEFT JOIN public.location_catalog_photos lcp ON lcp.catalog_id=lc.id
    WHERE lcs.metadata_json->>'sourceRegistry'='belarus-by-v2'
      AND NOT ${hiddenByEditorSql("lc")}
      AND (
        lcp.catalog_id IS NULL OR lcp.is_approved=false OR lcp.attribution IS NULL OR btrim(lcp.attribution)='' OR
        lcp.license_code IS NULL OR btrim(lcp.license_code)='' OR lcp.source_page_url IS NULL OR
        btrim(lcp.source_page_url)='' OR lcp.verified_at IS NULL OR lcp.webp IS NULL OR
        ((lcp.width < 1200 OR lcp.height < 675) AND NOT (
          lcs.metadata_json->>'registryKey'='struve-ossownitza'
          AND lcp.width = 920 AND lcp.height = 609
          AND lower(regexp_replace(btrim(lcp.license_code), '[ _]+', '-', 'g'))='proprietary-approved'
          AND lcp.source_url='https://whc.unesco.org/uploads/nominations/1187.pdf'
          AND lcp.source_page_url='https://whc.unesco.org/uploads/nominations/1187.pdf'
        ))
      )`,
);
const remaining = Number(remainingRows[0]?.count ?? 0);
console.log(JSON.stringify({ mode: apply ? "apply" : "preview", scanned: rows.length, approved, unresolved: unresolved.length, remaining, items: report }, null, 2));
if (requireAll && report.some((item) => item.status === "error")) process.exitCode = 2;
else if (requireAll && (unresolved.length || remaining > 0)) process.exitCode = 3;
