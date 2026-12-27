import "../src/env.js";
import { IMPORTED_COLUMNS, SNAPSHOT_COLUMNS } from "../src/catalog/belarusBy.js";
import { query, queryOne, withTransaction, type DbClient } from "../src/db.js";

function canonicalJson(value: unknown): string {
  if (value instanceof Date) return canonicalJson(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The index writes rag_* on every run, and a snapshot of an older import holds fewer columns: neither is an edit. */
function fieldsMatch(current: Record<string, unknown>, expected: Record<string, unknown>, fields: readonly string[]): boolean {
  return fields.every((field) => field.startsWith("rag_") || !Object.hasOwn(expected, field)
    || canonicalJson(current[field] ?? null) === canonicalJson(expected[field] ?? null));
}

async function snapshotById(client: DbClient, catalogId: string): Promise<Record<string, unknown> | null> {
  const result = await client.query<Record<string, unknown>>(
    `SELECT ${SNAPSHOT_COLUMNS} FROM public.location_catalog WHERE id=$1 FOR UPDATE`,
    [catalogId],
  );
  return result.rows[0] ?? null;
}

const requestedRun = process.argv.find((arg) => arg.startsWith("--run="))?.slice("--run=".length).trim();
const run = requestedRun
  ? await queryOne<{ run_id: string; status: string }>(
      `SELECT run_id,status FROM public.location_catalog_import_runs WHERE run_id=$1 AND source_name='belarus-by-registry'`, [requestedRun],
    )
  : await queryOne<{ run_id: string; status: string }>(
      `SELECT run_id,status FROM public.location_catalog_import_runs
       WHERE source_name='belarus-by-registry' AND status='completed' ORDER BY completed_at DESC NULLS LAST,started_at DESC LIMIT 1`,
    );

if (!run) throw new Error("No completed Belarus.by import run found");
if (run.status === "rolled-back") throw new Error(`Import run ${run.run_id} is already rolled back`);

const changes = await query<{
  id: number;
  catalog_id: string;
  action: string;
  before_json: Record<string, unknown> | null;
  after_json: Record<string, unknown> | null;
}>(
  `SELECT id,catalog_id,action,before_json,after_json
   FROM public.location_catalog_change_history WHERE run_id=$1 ORDER BY id DESC`,
  [run.run_id],
);

let restored = 0;
let removedDraftCreates = 0;
const conflicts: Array<{ catalogId: string; action: string; reason: string }> = [];

await withTransaction(async (client) => {
  for (const change of changes) {
    const current = await snapshotById(client, change.catalog_id);
    if (change.action === "create") {
      if (!current) continue;
      if (current.content_status !== "draft" || current.is_active) {
        conflicts.push({ catalogId: change.catalog_id, action: change.action, reason: "created row is no longer an untouched inactive draft" });
        continue;
      }
      if (!change.after_json || !fieldsMatch(current, change.after_json, Object.keys(current))) {
        conflicts.push({ catalogId: change.catalog_id, action: change.action, reason: "created draft was edited after import" });
        continue;
      }
      const result = await client.query(
        `DELETE FROM public.location_catalog
         WHERE id=$1 AND source_reference LIKE 'belarus-by-registry:%' AND content_status='draft' AND is_active=false`,
        [change.catalog_id],
      );
      if ((result.rowCount ?? 0) > 0) removedDraftCreates += 1;
      else conflicts.push({ catalogId: change.catalog_id, action: change.action, reason: "created row is no longer an untouched inactive draft" });
      continue;
    }

    const before = change.before_json;
    const after = change.after_json;
    if (!before || !after || !current) continue;
    if (!fieldsMatch(current, after, IMPORTED_COLUMNS)) {
      // A repeated rollback meets the rows that the first one has already returned.
      if (fieldsMatch(current, before, IMPORTED_COLUMNS)) continue;
      conflicts.push({ catalogId: change.catalog_id, action: change.action, reason: "imported fields were edited after import" });
      continue;
    }
    // A column that the snapshot does not hold keeps its current value.
    await client.query(
      `UPDATE public.location_catalog AS lc SET
         (${IMPORTED_COLUMNS.join(",")})=(
           SELECT ${IMPORTED_COLUMNS.join(",")} FROM jsonb_populate_record(lc,$2::jsonb)
         ),
         rag_status='pending',rag_indexed_at=NULL
       WHERE lc.id=$1`,
      [change.catalog_id, JSON.stringify(before)],
    );
    restored += 1;
  }

  // Only rows that this run has inserted: older releases also wrote their run into sources known before it.
  await client.query(
    `DELETE FROM public.location_catalog_sources
     WHERE import_run_id=$1 AND NOT (catalog_id = ANY($2::text[]))
       AND created_at >= (SELECT started_at FROM public.location_catalog_import_runs WHERE run_id=$1)`,
    [run.run_id, conflicts.map((item) => item.catalogId)],
  );

  await client.query(
    `UPDATE public.location_catalog_import_runs
     SET status=$2,rolled_back_at=CASE WHEN $2='rolled-back' THEN now() ELSE rolled_back_at END,
         metadata_json=metadata_json || $3::jsonb
     WHERE run_id=$1`,
    [
      run.run_id,
      conflicts.length ? "rollback-conflict" : "rolled-back",
      JSON.stringify({ rollbackRestored: restored, rollbackRemovedDraftCreates: removedDraftCreates, rollbackConflicts: conflicts }),
    ],
  );
});

console.log(JSON.stringify({ runId: run.run_id, restored, removedDraftCreates, conflicts }, null, 2));
if (conflicts.length) {
  console.warn(`[belarus-by] rollback kept ${conflicts.length} post-import edits; review conflicts manually`);
  process.exitCode = 2;
}
