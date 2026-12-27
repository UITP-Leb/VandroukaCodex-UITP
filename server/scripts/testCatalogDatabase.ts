import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { LEGACY_CATEGORY_GROUPS, normalizeCatalogCategory } from "../src/catalog/contracts.js";
import { pool, query, queryOne } from "../src/db.js";
import { indexKnowledgeBase } from "../src/rag/indexer.js";
import { seedLocationCatalog } from "../src/seeds/locationCatalog.js";
import { TOP_BELARUS_ATTRACTIONS } from "../src/seeds/attractions.js";

const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
if (
  !["127.0.0.1", "localhost"].includes(databaseUrl.hostname) ||
  databaseUrl.port !== "55432" ||
  !databaseUrl.pathname.endsWith("_qa")
) {
  throw new Error("Catalog database test requires the isolated loopback QA database");
}

const sentinelId = "qa-catalog-preservation-sentinel";
const hiddenIds = ["qa-catalog-draft", "qa-catalog-rejected"];
const detailedPrefix = "qa-catalog-detailed-";
const canonicalId = TOP_BELARUS_ATTRACTIONS[0]!.id;
const original = await queryOne<{
  content_status: string;
  is_active: boolean;
  moderated_at: Date | null;
  moderated_by: string | null;
  photo_source_url: string | null;
  photo_attribution: string | null;
  photo_license_code: string | null;
  photo_verified_at: Date | null;
  photo_approved: boolean;
  rag_status: string;
  rag_indexed_at: Date | null;
}>(
  `SELECT content_status,is_active,moderated_at,moderated_by,photo_source_url,
          photo_attribution,photo_license_code,photo_verified_at,photo_approved,
          rag_status,rag_indexed_at
   FROM location_catalog WHERE id=$1`,
  [canonicalId],
);
const ragBefore = await query<{ id: string; rag_status: string; rag_indexed_at: Date | null }>(
  "SELECT id,rag_status,rag_indexed_at FROM location_catalog",
);
const chunksBefore = await query<{ id: string }>("SELECT id FROM knowledge_chunks");

try {
  await seedLocationCatalog();
  await query(
    `INSERT INTO location_catalog(
       id,name_key,name,description_key,description,category,rating,price,duration,image,
       lat,lng,is_active,content_status,source_reference,name_ru,name_en,description_ru,
       description_en,locale_fallbacks,rag_status
     ) VALUES(
       $1,'qa.catalog.sentinel.name','QA preservation sentinel','qa.catalog.sentinel.description',
       'Non-canonical row that must survive seed reruns','culture',0,'','','',53.9,27.56,
       true,'published','qa-catalog:test-sentinel','QA preservation sentinel',
       'QA preservation sentinel','Non-canonical row that must survive seed reruns',
       'Non-canonical row that must survive seed reruns',ARRAY['be','zh'],'pending'
     ) ON CONFLICT(id) DO UPDATE SET content_status='published',is_active=true`,
    [sentinelId],
  );

  await query(
    `UPDATE location_catalog SET
       content_status='rejected',is_active=false,moderated_at=now(),moderated_by='qa-catalog@example.test',
       photo_source_url='https://example.test/source',photo_attribution='QA Photographer',
       photo_license_code='cc-by-4.0',photo_verified_at=now(),photo_approved=true,
       rag_status='indexed',rag_indexed_at=now()
     WHERE id=$1`,
    [canonicalId],
  );

  await seedLocationCatalog();
  await seedLocationCatalog();

  const canonicalCount = await queryOne<{ count: number }>(
    "SELECT count(*)::int AS count FROM location_catalog WHERE id = ANY($1::text[])",
    [TOP_BELARUS_ATTRACTIONS.map((place) => place.id)],
  );
  assert.equal(canonicalCount?.count, TOP_BELARUS_ATTRACTIONS.length, "seed must remain cardinality-idempotent");
  assert.equal(await queryOne("SELECT id FROM location_catalog WHERE id=$1", [sentinelId]).then(Boolean), true, "seed removed an unrelated row");

  const preserved = await queryOne<{
    content_status: string;
    is_active: boolean;
    photo_attribution: string | null;
    photo_approved: boolean;
    rag_status: string;
    rag_indexed_at: Date | null;
  }>(
    `SELECT content_status,is_active,photo_attribution,photo_approved,rag_status,rag_indexed_at
     FROM location_catalog WHERE id=$1`,
    [canonicalId],
  );
  assert.equal(preserved?.content_status, "rejected", "seed overrode moderation status");
  assert.equal(preserved?.is_active, false, "seed reactivated a moderated row");
  assert.equal(preserved?.photo_attribution, "QA Photographer", "seed replaced approved photo provenance");
  assert.equal(preserved?.photo_approved, true, "seed revoked approved photo rights");
  assert.equal(preserved?.rag_status, "indexed", "unchanged seed rerun reset RAG status");
  assert.ok(preserved?.rag_indexed_at, "unchanged seed rerun cleared RAG timestamp");

  for (const [id, status] of [[hiddenIds[0], "draft"], [hiddenIds[1], "rejected"]]) {
    await query(
      `INSERT INTO location_catalog(
         id,name_key,name,description_key,description,category,rating,price,duration,image,
         lat,lng,is_active,content_status,source_reference
       ) VALUES($1,$1,$1,$1,'QA hidden catalog row','culture',0,'','','',53.9,27.56,true,$2,$1)
       ON CONFLICT(id) DO UPDATE SET content_status=EXCLUDED.content_status,is_active=true`,
      [id, status],
    );
  }
  const leaked = await query<{ id: string }>(
    "SELECT id FROM location_catalog WHERE is_active=true AND content_status='published' AND id=ANY($1::text[])",
    [hiddenIds],
  );
  assert.deepEqual(leaked, [], "draft/rejected catalog rows entered the public set");

  // The canonical place is hidden now and still carries the mark it had while it was public.
  await query("UPDATE location_catalog SET rag_status='indexed',rag_indexed_at=now() WHERE id=$1", [hiddenIds[0]]);
  // Without vectors: the status does not depend on them, and the test needs no provider.
  delete process.env.OPENROUTER_API_KEY;
  await indexKnowledgeBase();
  const ragState = await query<{ id: string; rag_status: string; dated: boolean; chunks: number }>(
    `SELECT l.id,l.rag_status,l.rag_indexed_at IS NOT NULL AS dated,
            (SELECT count(*)::int FROM knowledge_chunks k WHERE k.source='location_catalog' AND k.source_id=l.id) AS chunks
     FROM location_catalog l WHERE l.id = ANY($1::text[]) ORDER BY l.id`,
    [[sentinelId, hiddenIds[0], canonicalId]],
  );
  assert.deepEqual(
    Object.fromEntries(ragState.map((row) => [row.id, [row.rag_status, row.dated, row.chunks]])),
    {
      [sentinelId]: ["indexed", true, 1],
      [hiddenIds[0]!]: ["pending", false, 0],
      [canonicalId]: ["pending", false, 0],
    },
    "the index status must describe what the index really holds",
  );

  const detailed = [...new Set([...Object.values(LEGACY_CATEGORY_GROUPS).flat(), "church", "hotel", " Zoo "])];
  for (const category of detailed) {
    await query(
      `INSERT INTO location_catalog(
         id,name_key,name,description_key,description,category,source_category,rating,price,duration,image,lat,lng,is_active,content_status
       ) VALUES($1,$1,$1,$1,'QA detailed category',$2,$3,0,'','','',53.9,27.56,false,'draft')`,
      [`${detailedPrefix}${category}`, category, category === "church" ? "Костёл" : null],
    );
  }
  const migration = await readFile(new URL("../migrations/129_catalog_category_groups.sql", import.meta.url), "utf8");
  await pool.query(migration);
  await pool.query(migration);
  for (const category of detailed) {
    const row = await queryOne<{ category: string; source_category: string | null }>(
      "SELECT category,source_category FROM location_catalog WHERE id=$1", [`${detailedPrefix}${category}`],
    );
    const known = Object.hasOwn(LEGACY_CATEGORY_GROUPS, category);
    assert.deepEqual(row, {
      category: normalizeCatalogCategory(category),
      source_category: category === "church" ? "Костёл" : known ? null : category.trim(),
    }, `category ${category} must move to its group and keep the detail`);
  }

  console.log("Catalog database contracts: seed idempotency, preservation, index status and category groups passed");
} finally {
  await query("DELETE FROM location_catalog WHERE id = ANY($1::text[]) OR id LIKE $2", [[sentinelId, ...hiddenIds], `${detailedPrefix}%`]);
  await query("DELETE FROM knowledge_chunks WHERE NOT (id = ANY($1::text[]))", [chunksBefore.map((row) => row.id)]);
  await query(
    `UPDATE location_catalog l SET rag_status=b.rag_status,rag_indexed_at=b.rag_indexed_at
     FROM jsonb_to_recordset($1::jsonb) AS b(id text,rag_status text,rag_indexed_at timestamptz) WHERE l.id=b.id`,
    [JSON.stringify(ragBefore)],
  );
  if (original) {
    await query(
      `UPDATE location_catalog SET
         content_status=$1,is_active=$2,moderated_at=$3,moderated_by=$4,
         photo_source_url=$5,photo_attribution=$6,photo_license_code=$7,
         photo_verified_at=$8,photo_approved=$9,rag_status=$10,rag_indexed_at=$11
       WHERE id=$12`,
      [
        original.content_status, original.is_active, original.moderated_at, original.moderated_by,
        original.photo_source_url, original.photo_attribution, original.photo_license_code,
        original.photo_verified_at, original.photo_approved, original.rag_status,
        original.rag_indexed_at, canonicalId,
      ],
    );
  } else {
    await query(
      `UPDATE location_catalog SET
         moderated_at=NULL,moderated_by=NULL,photo_source_url=NULL,photo_attribution=NULL,
         photo_license_code=NULL,photo_verified_at=NULL,photo_approved=false,
         content_status='pending',is_active=true,rag_status='pending',rag_indexed_at=NULL
       WHERE id=$1`,
      [canonicalId],
    );
    await seedLocationCatalog();
  }
  await pool.end();
}
