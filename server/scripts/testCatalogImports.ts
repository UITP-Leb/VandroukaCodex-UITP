import "./qaDatabase.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";

import { importBelarusByCatalog } from "../src/catalog/belarusBy.js";
import { BELARUS_BY_CATALOG_REGISTRY } from "../src/catalog/belarusByRegistry.js";
import { V10_LODGING_REGISTRY } from "../src/catalog/lodgingRegistry.js";
import { stableBelarusTravelId, type BelarusTravelCard } from "../src/catalog/belarusTravel.js";
import { pool, query, queryOne } from "../src/db.js";
import { PRICE_TEXTS } from "./samplePriceTexts.js";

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
    // A script ends when its last idle connection is closed.
    env: { ...process.env, DB_POOL_IDLE_TIMEOUT_MS: "100" }, stdio: ["ignore", "pipe", "pipe"],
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
async function rollback(expectedCode = 0, ...args: string[]): Promise<{ restored: number; removedDraftCreates: number; conflicts: Array<{ catalogId: string }> }> {
  const { code, output } = await script("rollbackBelarusByCatalog.ts", ...args);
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

  // Their snapshots hold fewer columns; the ones they hold are returned.
  await query(
    `UPDATE location_catalog_change_history SET
       before_json=before_json-'geocoding_source'-'last_verified_at'-'moderated_at'-'moderated_by',
       after_json=after_json-'geocoding_source'-'last_verified_at'-'moderated_at'-'moderated_by' WHERE run_id=$1`,
    [first.runId],
  );
  const result = await rollback(0, `--run=${first.runId}`);
  assert.equal(result.restored, first.updated);
  assert.equal(result.removedDraftCreates, first.created);
  assert.equal((await place("mir-castle-mir-grodnenskaya-oblast"))?.address, null);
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

/** A small copy of the source: only synthetic pages, served from this process. */
const SITE_PAGES = new Map<string, string>();
const REUSE = "Перепечатка материалов возможна только с использованием активной ссылки на ресурс.";
const landmark = (title: string, point: [number, number]) => `<html><body><main><h1>${title}</h1>
  <p>${title}: место из синтетической страницы, у которого есть описание достаточной длины для проверки импорта в каталог.</p>
  <div><strong>Адрес:</strong><ul><li>Минская область, г. Проба, ул. Первая, 1</li></ul></div>
  <h2>Стоимость</h2><p>Взрослый билет – 12 руб. Дети до 6 лет – бесплатно.</p><h2>Режим работы</h2><p>вторник-воскресенье 10:00–18:00</p>
  <p>Продолжительность посещения: 2 часа.</p></main><script>var place = { lat: ${point[0]}, lng: ${point[1]} };</script></body></html>`;
const site = createServer((request, response) => {
  const asked = decodeURIComponent(request.url ?? "/").replace(/(.)\/$/, "$1");
  const slugs = [...SITE_PAGES.keys()];
  const body = asked === "/" ? `<html><body>${REUSE}</body></html>`
    : asked === "/robots.txt" ? "User-agent: *"
      : asked === "/sitemap.xml" ? slugs.map((slug) => `<loc>http://${request.headers.host}/landmarks/${slug}</loc>`).join("")
        : SITE_PAGES.get(asked.replace("/landmarks/", ""));
  response.writeHead(body == null ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "");
});
const siteUrl = () => `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
const travelCards = (key: string) => query<Row>(
  "SELECT id,name,lat::float8 AS lat,entry_fee::float8 AS fee,source_url,content_status FROM location_catalog WHERE source_url LIKE $1 ORDER BY id", [`%${key}%`],
);

/** The direct import writes new cards, refreshes them and says when the source could not be read. */
async function directImportWritesCards(): Promise<void> {
  const run = (...args: string[]) => script(
    "importBelarusTravelCatalog.ts", `--base-url=${siteUrl()}`, "--no-photos", "--no-geocode", `--report=${path.join(folder, "report.json")}`, ...args,
  );
  SITE_PAGES.clear();
  SITE_PAGES.set("qa-first", landmark("Первое место", [53.91, 27.51]));
  SITE_PAGES.set("qa-second", landmark("Второе место", [53.95, 27.55]));
  const first = await run();
  assert.equal(first.code, 0, first.output);
  assert.match(first.output, /"inserted":2/);
  SITE_PAGES.set("qa-first", landmark("Первое место с новым названием", [53.92, 27.51]));
  const second = await run();
  assert.equal(second.code, 0, second.output);
  assert.match(second.output, /"updated":2/);
  const cards = (await travelCards("/landmarks/qa-")).map(({ name, lat, fee, content_status }) => ({ name, lat, fee, content_status }));
  assert.deepEqual(cards.sort((a, b) => Number(a.lat) - Number(b.lat)), [
    { name: "Первое место с новым названием", lat: 53.92, fee: 12, content_status: "published" },
    { name: "Второе место", lat: 53.95, fee: 12, content_status: "published" },
  ]);
  for (const slug of SITE_PAGES.keys()) SITE_PAGES.set(slug, "<html><body>Технические работы</body></html>");
  for (const args of [["--dry-run"], []]) {
    const broken = await run(...args);
    assert.equal(broken.code, 1, broken.output);
    assert.match(broken.output, /FAIL none of 2 pages could be read/);
  }
}

type SnapshotPlace = { slug: string; title: string; city: string; point: [number, number]; text: string };
const snapshotItem = ({ slug, title, city, point, text }: SnapshotPlace) => {
  const url = `https://ru.belarus.travel/landmarks/${slug}`;
  const card: BelarusTravelCard = {
    sourceUrl: url, slug, title, description: text, category: "culture", objectKind: "attraction", sourceCategory: null, sourceTags: [],
    address: `г. ${city}`, city, region: "Минская область", latitude: point[0], longitude: point[1], geocodingSource: "belarus.travel",
    entryFee: 0, priceDetails: "Взрослый билет – 12 руб. Дети до 6 лет – бесплатно.", workingHours: null, durationMinutes: null, durationDetails: null,
    imageUrl: null, contactWebsite: null, contactEmail: null, contactPhone: null, fetchedAt: "2026-08-15T12:00:00.000Z",
  };
  return { url, id: stableBelarusTravelId(url), status: "ready", card, localPhoto: null as string | null, photoError: null };
};
async function writeSnapshot(results: unknown[]): Promise<string> {
  const file = path.join(folder, "places.json");
  await writeFile(file, JSON.stringify({ generatedAt: "", source: "https://ru.belarus.travel", reuseNoticeFound: true, discovered: results.length, results }));
  return `--input=${file}`;
}

/** Places that share a name stay two cards; a card without a source page is recognised by its name where it stands. */
async function sameNamesStayApart(): Promise<void> {
  const places: SnapshotPlace[] = [
    { slug: "qa-monument-1", title: "Памятник «Проба»", city: "Проба", point: [53.9, 27.5], text: "Первый памятник" },
    { slug: "qa-monument-2", title: "Памятник «Проба»", city: "Проба", point: [53.99, 27.5], text: "Второй памятник" },
    { slug: "qa-manor", title: "Усадьба Пробная", city: "Проба", point: [53.7, 27.1], text: "Усадьба" },
  ];
  const manual = async (id: string, lat: number) => {
    await query(
      `INSERT INTO location_catalog(id,name_key,name,description_key,description,category,price,duration,image,lat,lng,city)
       VALUES($1,$1,'Усадьба «Пробная»',$1,'','culture','','','',$2,27.1,'Проба')`,
      [id, lat],
    );
  };
  await manual("qa-manor-far", 53.8);
  await manual("qa-manor-near", 53.705);
  // A second record that was merged into the card above stands even closer.
  await manual("qa-manor-merged", 53.7);
  await edit("qa-manor-merged", "content_status='archived',is_active=false,source_reference='MERGED_INTO:qa-manor-near'");
  const input = await writeSnapshot(places.map(snapshotItem));
  for (const expected of [/"inserted":2,"photo:missing":3,"updated":1/, /"updated":3/]) {
    const { code, output } = await script("importBelarusTravelSnapshot.ts", input);
    assert.equal(code, 0, output);
    assert.match(output, expected);
    const cards = await query<Row>("SELECT id,description,lat::float8 AS lat,entry_fee::float8 AS fee FROM location_catalog WHERE source_url LIKE '%/landmarks/qa-%' ORDER BY description");
    assert.deepEqual(cards, [
      { id: snapshotItem(places[1]!).id, description: "Второй памятник", lat: 53.99, fee: 12 },
      { id: snapshotItem(places[0]!).id, description: "Первый памятник", lat: 53.9, fee: 12 },
      { id: "qa-manor-near", description: "Усадьба", lat: 53.7, fee: 12 },
    ]);
  }
  assert.equal((await place("qa-manor-merged"))?.content_status, "archived");
  // The page of the merged record itself does not publish it again.
  await edit("qa-manor-merged", "source_url='https://ru.belarus.travel/landmarks/qa-manor-old'");
  const old = await script("importBelarusTravelSnapshot.ts", await writeSnapshot([snapshotItem({ ...places[2]!, slug: "qa-manor-old" })]));
  assert.match(old.output, /"preserved-moderated":1/, old.output);
  const merged = await place("qa-manor-merged");
  assert.deepEqual([merged?.content_status, merged?.is_active, merged?.source_reference], ["archived", false, "MERGED_INTO:qa-manor-near"]);
  await edit("qa-manor-merged", "source_url=NULL");

  // The photo of a place that is not in the catalog does not go to its namesake.
  const photo = await sharp({ create: { width: 1300, height: 800, channels: 3, background: "#446688" } }).webp().toBuffer();
  await writeFile(path.join(folder, "photo.webp"), photo);
  const withPhoto = (place: SnapshotPlace) => {
    const item = snapshotItem(place);
    return { ...item, localPhoto: "photo.webp", card: { ...item.card, imageUrl: "https://cdn.belarus.travel/photo.webp" } };
  };
  await query("DELETE FROM location_catalog WHERE id = ANY($1::text[])", [[snapshotItem(places[1]!).id, "qa-manor-near"]]);
  const repair = await script("repairBelarusTravelSnapshotPhotos.ts", await writeSnapshot(places.map(withPhoto)));
  assert.equal(repair.code, 0, repair.output);
  assert.match(repair.output, /"parent:missing":2/);
  const photos = await query<{ id: string }>("SELECT catalog_id AS id FROM location_catalog_photos WHERE source_page_url LIKE '%/landmarks/qa-%'");
  assert.deepEqual(photos, [{ id: snapshotItem(places[0]!).id }]);
}

/** A snapshot with many unread pages is not imported, and a clean collection replaces the former one only when it is good. */
async function incompleteSnapshotIsRefused(): Promise<void> {
  const ready = snapshotItem({ slug: "qa-ready", title: "Готовое место", city: "Проба", point: [53.9, 27.5], text: "Готовое место" });
  const input = await writeSnapshot([ready, { url: "https://ru.belarus.travel/landmarks/qa-lost", status: "failed", reason: "HTTP 503" }]);
  const refused = await script("importBelarusTravelSnapshot.ts", input);
  assert.equal(refused.code, 1, refused.output);
  assert.equal((await travelCards("qa-ready")).length, 0);
  const allowed = await script("importBelarusTravelSnapshot.ts", input, "--max-failed=50");
  assert.equal(allowed.code, 0, allowed.output);
  assert.equal((await travelCards("qa-ready")).length, 1);

  const out = path.join(folder, "snapshot");
  const collect = (...args: string[]) => script("scrapeBelarusTravelSnapshot.ts", `--base-url=${siteUrl()}`, "--no-photos", "--clean", `--out=${out}`, ...args);
  const collected = async () => JSON.parse(await readFile(path.join(out, "places.json"), "utf8")) as { counts?: Row; former?: boolean };
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, "places.json"), JSON.stringify({ former: true }));
  SITE_PAGES.clear();
  SITE_PAGES.set("qa-one", landmark("Первое место", [53.91, 27.51]));
  SITE_PAGES.set("qa-two", "<html><body>Технические работы</body></html>");
  const lost = await collect("--no-geocode");
  assert.equal(lost.code, 1, lost.output);
  assert.match(lost.output, /FAIL 1 of 2 pages failed/);
  assert.ok((await collected()).former, "the former snapshot stays");
  SITE_PAGES.set("qa-two", landmark("Второе место", [53.95, 27.55]));
  const early = await collect("--no-geocode", "--offset=5", "--limit=5");
  assert.equal(early.code, 1, early.output);
  assert.ok((await collected()).former, "a run that stops before collecting leaves the former snapshot");
  const good = await collect("--no-geocode");
  assert.equal(good.code, 0, good.output);
  assert.deepEqual((await collected()).counts, { ready: 2 });
  await assert.rejects(readFile(path.join(`${out}.partial`, "places.json")), "nothing is left next to it");
}

/** A second run of the lodging and key object scripts keeps what an editor has changed or archived. */
async function repeatedRunsKeepEditorsCards(): Promise<void> {
  const lodging = () => script("importV10LodgingCatalog.ts", "--apply", "--no-photos");
  const photos = (ids: string[]) => query(
    `INSERT INTO location_catalog_photos(catalog_id,webp,width,height,byte_size,content_hash,source_url,attribution,license_code,source_page_url,verified_at,is_approved)
     SELECT id,'\\x00',1600,900,1,id,'https://example.org/a.webp','QA','CC-BY-4.0','https://example.org/a',now(),true FROM unnest($1::text[]) AS id
     ON CONFLICT (catalog_id) DO NOTHING`,
    [ids],
  );
  const state = async (id: string) => { const row = await place(id); return [row?.description, row?.content_status, row?.is_active]; };
  const first = await lodging();
  assert.equal(first.code, 0, first.output);
  const [archived, corrected, plain] = V10_LODGING_REGISTRY.map((entry) => entry.id) as [string, string, string];
  await photos(V10_LODGING_REGISTRY.map((entry) => entry.id));
  assert.equal((await lodging()).code, 0);
  assert.equal((await state(plain))[1], "published");

  const signed = "moderated_at=now(),moderated_by=$2";
  await edit(archived, `content_status='archived',is_active=false,${signed}`, [EDITOR]);
  await edit(corrected, `description='Текст редактора',working_hours='10:00-12:00',${signed}`, [EDITOR]);
  await edit(plain, "description='Старый текст'");
  const again = await lodging();
  assert.equal(again.code, 0, again.output);
  assert.match(again.output, new RegExp(`"hiddenByEditor": \\[\\s*"${archived}"\\s*\\]`));
  assert.deepEqual((await state(archived)).slice(1), ["archived", false]);
  assert.deepEqual(await state(corrected), ["Текст редактора", "published", true]);
  assert.equal((await place(corrected))?.working_hours, "10:00-12:00");
  assert.equal((await place(corrected))?.moderated_by, EDITOR);
  assert.notEqual((await state(plain))[0], "Старый текст", "a card of the import itself is refreshed");

  const [church, cathedral] = ["kalozha-church-grodno-grodnenskaya-oblast", "saint-sophia-cathedral-polotsk-vitebskaya-oblast"];
  await edit(church, `content_status='archived',is_active=false,${signed}`, [EDITOR]);
  await edit(cathedral, `address='Адрес редактора',${signed}`, [EDITOR]);
  const applied = await script("applyV9KeyCatalogData.ts", "--apply");
  assert.equal(applied.code, 0, applied.output);
  await edit(church, "address='Адрес редактора'");
  await photos([
    church, cathedral, "dombrovka-lock-augustow-canal-sopotskin", "official-polotsk-transfiguration", "brest-fortress-brest-brestskaya-oblast",
  ]);
  const published = await script("publishV9KeyCatalog.ts", "--apply");
  assert.equal(published.code, 0, published.output);
  assert.deepEqual((await state(church)).slice(1), ["archived", false]);
  assert.equal((await place(cathedral))?.address, "Адрес редактора");
  const second = "official-polotsk-transfiguration";
  assert.deepEqual((await state(second)).slice(1), ["published", true]);

  // A card that was merged into another one is not published again.
  await edit(second, `content_status='archived',is_active=false,source_reference='MERGED_INTO:${cathedral}'`);
  assert.equal((await script("publishV9KeyCatalog.ts", "--apply")).code, 0);
  assert.deepEqual((await state(second)).slice(1), ["archived", false]);
}

/** The content audit looks for the card of a place itself, not for any card of its city, and fails when one is missing. */
async function contentAuditFindsMissingCards(): Promise<void> {
  await importNow();
  const nesvizh = "nesvizh-palace-nesvizh-minskaya-oblast";
  await query(
    `INSERT INTO location_catalog_photos(catalog_id,webp,width,height,byte_size,content_hash,source_url,attribution,license_code,source_page_url,verified_at,is_approved)
     SELECT id,'\\x00',1600,900,1,id,'https://example.org/a.webp','QA','CC-BY-4.0','https://example.org/a',now(),true FROM location_catalog
     WHERE is_active AND id<>$1 ON CONFLICT (catalog_id) DO NOTHING`,
    [nesvizh],
  );
  const audit = async () => {
    const { code, output } = await script("qa-audit-client-content-v8.mjs", `--out-dir=${folder}`, "--backend=http://127.0.0.1:9");
    const summary = JSON.parse(await readFile(path.join(folder, "qa-content-audit-v8.json"), "utf8")) as {
      clientCriticalPlaces: Array<{ id: string; publicCardPresent: boolean; found: Array<{ id: string }> }>;
    };
    return { code, output, place: (id: string) => summary.clientCriticalPlaces.find((item) => item.id === id)! };
  };
  const { code, output, place: found } = await audit();
  assert.deepEqual(found("unesco-nesvizh"), { ...found("unesco-nesvizh"), publicCardPresent: false });
  assert.deepEqual(found("unesco-nesvizh").found.map((row) => row.id), [nesvizh]);
  assert.equal(found("unesco-mir").publicCardPresent, true);
  assert.equal(code, 1, output);
  assert.match(output, /FAIL: \d+ critical attractions have no public card/);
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

const folder = await mkdtemp(path.join(tmpdir(), "catalog-imports-"));
await new Promise<void>((ready) => site.listen(0, "127.0.0.1", ready));
try {
  for (const scenario of [
    rollbackReturnsTheCatalog, rollbackKeepsOlderSources, reviewStopsTheImport, editorsWorkStays, hiddenCardsStayHidden,
    storedFeesAreCountedAgain, directImportWritesCards, sameNamesStayApart, incompleteSnapshotIsRefused,
    repeatedRunsKeepEditorsCards, contentAuditFindsMissingCards,
  ].filter((scenario) => !process.argv[2] || scenario.name === process.argv[2])) {
    await scenario();
    await restore();
  }
} finally {
  site.close();
  await rm(folder, { recursive: true, force: true });
  await restore();
  await query(`DROP TABLE ${SAVED}`);
  await pool.end();
}
console.log("Catalog imports: all assertions passed");
