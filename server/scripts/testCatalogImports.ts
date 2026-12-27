import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

import { importBelarusByCatalog } from "../src/catalog/belarusBy.js";
import { BELARUS_BY_CATALOG_REGISTRY } from "../src/catalog/belarusByRegistry.js";
import { pool, query, queryOne } from "../src/db.js";
import { PRICE_TEXTS } from "./samplePriceTexts.js";

const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
if (
  !["127.0.0.1", "localhost"].includes(databaseUrl.hostname) ||
  databaseUrl.port !== "55432" ||
  !databaseUrl.pathname.endsWith("_qa")
) {
  throw new Error("Catalog import test requires the isolated loopback QA database");
}

type Row = Record<string, unknown>;
const EDITOR = "editor@qa.test";
const polotskSource = BELARUS_BY_CATALOG_REGISTRY.find((entry) => entry.key === "polotsk-sophia")!.sources[0]!.url;

/** Everything about the catalog that a run may change; the index marks are its own business. */
const catalogState = async () => new Map((await query<Row & { id: string }>("SELECT * FROM location_catalog ORDER BY id"))
  .map(({ rag_status: _status, rag_indexed_at: _indexed, ...row }) => [row.id as string, row]));
const place = (id: string) => queryOne<Row>("SELECT * FROM location_catalog WHERE id=$1", [id]);
const edit = (id: string, set: string, values: unknown[] = []) =>
  query(`UPDATE location_catalog SET ${set} WHERE id=$1`, [id, ...values]);
const sources = (id?: string) => query<Row>(
  "SELECT catalog_id,source_url,source_name,source_type,created_at FROM location_catalog_sources WHERE $1::text IS NULL OR catalog_id=$1 ORDER BY id",
  [id ?? null],
);

/** Runs a script as a release does. The database pool of this process stays open. */
async function script(name: string, ...args: string[]): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, ["--import", "./node_modules/tsx/dist/loader.mjs", `scripts/${name}`, ...args], {
    env: process.env, stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += String(chunk); });
  return new Promise((done, failed) => {
    child.on("error", failed);
    child.on("close", (code) => done({ code, output }));
  });
}
const importNow = (options: Parameters<typeof importBelarusByCatalog>[0] = {}) =>
  importBelarusByCatalog({ dryRun: false, fetchSources: false, allowLargeChange: true, ...options });
async function rollback(expectedCode = 0): Promise<{ restored: number; removedDraftCreates: number; conflicts: Array<{ catalogId: string }> }> {
  const { code, output } = await script("rollbackBelarusByCatalog.ts");
  assert.equal(code, expectedCode, output);
  return JSON.parse(output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1));
}

const original = (await queryOne<{ id: string }>("SELECT id FROM location_catalog ORDER BY id LIMIT 1"))!;
const SAVED = "qa_catalog_before_imports";
await query(`DROP TABLE IF EXISTS ${SAVED}`);
await query(`CREATE TABLE ${SAVED} AS TABLE location_catalog`);
const columns = (await query<{ name: string }>(
  "SELECT column_name AS name FROM information_schema.columns WHERE table_name=$1 AND column_name<>'id'", [SAVED],
)).map((row) => row.name);

/** A rollback returns the catalog of the moment before the import, also after the index has marked the cards. */
async function rollbackReturnsTheCatalog(): Promise<void> {
  const before = await catalogState();
  const sourcesBefore = await sources();
  const report = await importNow();
  assert.ok(report.created > 0 && report.updated > 0, "the import has something to do");
  const changed = await place("mir-castle-mir-grodnenskaya-oblast");
  assert.ok(changed?.address, "the import fills an empty address");
  await query("UPDATE location_catalog SET rag_status='indexed',rag_indexed_at=now()");

  const result = await rollback();
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.restored, report.updated);
  assert.equal(result.removedDraftCreates, report.created);
  assert.deepEqual(await catalogState(), before);
  assert.deepEqual(await sources(), sourcesBefore);
}

/** A run that changed nothing owns no source, so its rollback removes none. */
async function rollbackKeepsOlderSources(): Promise<void> {
  const first = await importNow();
  const known = await sources();
  const state = await catalogState();
  const second = await importNow();
  assert.equal(second.updated, 0);
  assert.equal(second.created, 0);
  // Older releases wrote the number of the last run into every source.
  await query("UPDATE location_catalog_sources SET import_run_id=$1 WHERE import_run_id=$2", [second.runId, first.runId]);
  await rollback();
  assert.deepEqual(await sources(), known);
  assert.deepEqual(await catalogState(), state);
}

/** An import without errors stops before it writes when an entry needs a person. */
async function reviewStopsTheImport(): Promise<void> {
  const planned = await importBelarusByCatalog({ dryRun: true, fetchSources: false, allowLargeChange: true });
  assert.ok(planned.needsReview.length > 0, "the registry has an open entry");
  const before = await catalogState();
  const report = await importNow({ requireNoReview: true });
  assert.equal(report.needsReview.length, planned.needsReview.length);
  assert.equal(report.created + report.updated, 0);
  assert.deepEqual(await catalogState(), before);
}

/** What an editor saves while the sources are being checked, or has decided before, is not replaced. */
async function editorsWorkStays(): Promise<void> {
  const [mir, nesvizh, polotsk] = [
    "mir-castle-mir-grodnenskaya-oblast", "nesvizh-palace-nesvizh-minskaya-oblast", "saint-sophia-cathedral-polotsk-vitebskaya-oblast",
  ];
  await edit(nesvizh, "address='Адрес редактора',lat=53.2100000,lng=26.7000000,moderated_at=now(),moderated_by=$2", [EDITOR]);
  await query(
    `INSERT INTO location_catalog_sources(catalog_id,source_name,source_url,source_type,is_primary)
     VALUES($1,'Источник редактора',$2,'museum',true)`,
    [polotsk, polotskSource],
  );
  const realFetch = globalThis.fetch;
  let edited = false;
  globalThis.fetch = (async () => {
    if (!edited) {
      edited = true;
      await edit(mir, "address='ул. Редактора, 1',description='Текст редактора',moderated_at=now(),moderated_by=$2", [EDITOR]);
    }
    return new Response("synthetic page");
  }) as typeof fetch;
  let report;
  try {
    report = await importNow({ fetchSources: true });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(edited);
  const mirNow = await place(mir);
  assert.equal(mirNow?.address, "ул. Редактора, 1");
  assert.equal(mirNow?.description, "Текст редактора");
  const nesvizhNow = await place(nesvizh);
  assert.deepEqual([nesvizhNow?.address, Number(nesvizhNow?.lat), Number(nesvizhNow?.lng)], ["Адрес редактора", 53.21, 26.7]);
  assert.ok(report.keptByEditor.some((item) => item.catalogId === nesvizh), "the report names the kept card");
  const source = (await sources(polotsk)).find((row) => row.source_url === polotskSource);
  assert.deepEqual([source?.source_name, source?.source_type], ["Источник редактора", "museum"]);
  const mark = await queryOne<{ registry: string }>(
    "SELECT metadata_json->>'sourceRegistry' AS registry FROM location_catalog_sources WHERE catalog_id=$1 AND source_url=$2",
    [polotsk, polotskSource],
  );
  assert.equal(mark?.registry, "belarus-by-v2", "the release still finds the card");

  // An edit after the import stays and is reported.
  await edit(mir, "address='Новый адрес редактора'");
  const result = await rollback(2);
  assert.ok(result.conflicts.some((item) => item.catalogId === mir));
  assert.equal((await place(mir))?.address, "Новый адрес редактора");
  assert.ok((await sources(polotsk)).some((row) => row.source_url === polotskSource), "a source of an editor survives a rollback");
}

/** A draft goes public with a photo; the one an editor took off the site does not. */
async function hiddenCardsStayHidden(): Promise<void> {
  await importNow();
  const drafts = (await query<{ id: string }>(
    `SELECT id FROM location_catalog WHERE id LIKE 'official-%' AND content_status='draft' AND alesya_enabled
       AND id<>'official-polesie-radiation-reserve' ORDER BY id LIMIT 3`,
  )).map((row) => row.id);
  assert.equal(drafts.length, 3);
  const [hidden, handPhoto, plain] = drafts as [string, string, string];
  await query(
    `INSERT INTO location_catalog_photos(catalog_id,webp,width,height,byte_size,content_hash,source_url,attribution,license_code,source_page_url,verified_at,is_approved)
     SELECT id,'\\x00',1600,900,1,id,'https://example.org/a.webp','QA','CC-BY-4.0','https://example.org/a',now(),true FROM unnest($1::text[]) AS id`,
    [drafts],
  );
  await edit(hidden, "content_status='archived',moderated_at=now(),moderated_by=$2", [EDITOR]);
  await edit(hidden, "content_status='draft'");
  await edit(handPhoto, "moderated_at=now(),moderated_by=$2", [EDITOR]);
  const audit = (action: string, id: string) => query(
    `INSERT INTO admin_audit_log(admin_id,admin_email,admin_role,action,resource,resource_id) VALUES('qa',$1,'admin',$2,'location_catalog',$3)`,
    [EDITOR, action, id],
  );
  await audit("catalog.photo.upload", hidden);
  await audit("catalog.update", hidden);
  await audit("catalog.photo.upload", handPhoto);

  const { code, output } = await script("publishBelarusByCatalog.ts", "--apply");
  assert.equal(code, 0, output);
  const report = JSON.parse(output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1)) as { excluded: Array<{ id: string; reason: string }> };
  assert.ok(report.excluded.some((item) => item.id === hidden && item.reason === "hidden-by-editor"));
  const status = async (id: string) => { const row = await place(id); return [row?.content_status, row?.is_active]; };
  assert.deepEqual(await status(hidden), ["draft", false]);
  assert.deepEqual(await status(handPhoto), ["published", true]);
  assert.deepEqual(await status(plain), ["published", true]);

  // The next import changes nothing in the hidden card, and the release check does not ask for it.
  await importNow();
  assert.deepEqual(await status(hidden), ["draft", false]);
  const check = await script("validateOfficialCatalogRelease.ts");
  const verdict = JSON.parse(check.output.slice(check.output.indexOf("{"), check.output.lastIndexOf("}") + 1)) as Row & {
    hiddenByEditor: Array<{ id: string }>;
  };
  assert.ok(verdict.hiddenByEditor.some((item) => item.id === hidden));
}

/** The stored cards follow the same price rule as a new import; the ones an editor has saved do not change. */
async function storedFeesAreCountedAgain(): Promise<void> {
  const migration = readFileSync(new URL("../migrations/133_entry_fee_from_price_text.sql", import.meta.url), "utf8");
  const template = original.id;
  const add = (id: string, text: string, fee: number | null, moderated = false) => query(
    `INSERT INTO location_catalog(id,name_key,name,description_key,description,category,price,duration,image,lat,lng,content_status,
       source_url,source_reference,price_details,entry_fee,entry_fee_source_url,moderated_at,rag_status)
     SELECT $1,$1,$1,$1,description,category,'Бесплатно','','',lat,lng,'published','https://ru.belarus.travel/landmarks/'||$1,
       'belarus.travel:'||$1,$2,$3,'https://ru.belarus.travel/landmarks/'||$1,CASE WHEN $4 THEN now() END,'indexed'
     FROM location_catalog WHERE id=$5`,
    [id, text, fee, moderated, template],
  );
  for (const [index, [text]] of PRICE_TEXTS.entries()) await add(`qa-fee-${index}`, text, 0);
  await add("qa-fee-thousands", "Билет 1 200 руб.", 200);
  await add("qa-fee-other", "Билет 12 руб.", 11);
  await add("qa-fee-editor", "Взрослый билет – 12 руб. Дети до 6 лет – бесплатно.", 0, true);
  await query(migration);
  for (const [index, [text, expected]] of PRICE_TEXTS.entries()) {
    const row = await place(`qa-fee-${index}`);
    const fee = row?.entry_fee == null ? null : Number(row.entry_fee);
    assert.equal(fee, expected, `"${text}"`);
    assert.equal(row?.price, expected == null ? "Стоимость уточняйте" : expected === 0 ? "Бесплатно" : `${expected} BYN`);
    assert.equal(row?.entry_fee_source_url == null, expected == null);
    assert.equal(row?.rag_status, expected === 0 ? "indexed" : "pending");
  }
  const fee = async (id: string) => Number((await place(id))?.entry_fee);
  assert.deepEqual([await fee("qa-fee-thousands"), await fee("qa-fee-other"), await fee("qa-fee-editor")], [1200, 11, 0]);
  const state = await catalogState();
  await query(migration);
  assert.deepEqual(await catalogState(), state, "the second run changes nothing");
}

/** Leaves the catalog as it was found. */
async function restore(): Promise<void> {
  await query("DELETE FROM admin_audit_log WHERE admin_email=$1", [EDITOR]);
  await query(`DELETE FROM location_catalog WHERE id NOT IN (SELECT id FROM ${SAVED})`);
  await query("DELETE FROM location_catalog_sources WHERE metadata_json->>'sourceRegistry'='belarus-by-v2'");
  await query("DELETE FROM location_catalog_import_runs WHERE source_name='belarus-by-registry'");
  await query(
    `UPDATE location_catalog AS lc SET (${columns.join(",")})=(SELECT ${columns.join(",")} FROM ${SAVED} WHERE id=lc.id)`,
  );
}

try {
  for (const scenario of [
    rollbackReturnsTheCatalog, rollbackKeepsOlderSources, reviewStopsTheImport, editorsWorkStays, hiddenCardsStayHidden,
    storedFeesAreCountedAgain,
  ].filter((scenario) => !process.argv[2] || scenario.name === process.argv[2])) {
    await scenario();
    await restore();
  }
} finally {
  await restore();
  await query(`DROP TABLE ${SAVED}`);
  await pool.end();
}
console.log("Catalog imports: all assertions passed");
