import "./qaDatabase.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import sharp from "sharp";

import { syncCatalogPhotos } from "../src/background/tasks.js";
import { LEGACY_CATEGORY_GROUPS, normalizeCatalogCategory } from "../src/catalog/contracts.js";
import { importCatalogPhotoFromWebp } from "../src/catalog/photos.js";
import { PUBLIC_TOURIST_CANONICAL_SQL } from "../src/catalog/publicPolicy.js";
import { pool, query, queryOne } from "../src/db.js";
import { newsRouter } from "../src/news/routes.js";
import { seedNewsArticles } from "../src/news/seed.js";
import { indexKnowledgeBase } from "../src/rag/indexer.js";
import { ATTRACTION_TRANSLATIONS } from "../src/seeds/attractionTranslations.js";
import { seedLocationCatalog } from "../src/seeds/locationCatalog.js";
import { TOP_BELARUS_ATTRACTIONS } from "../src/seeds/attractions.js";
import { catalogRouter } from "../src/trips/routes/locations.js";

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

type Row = Record<string, unknown>;
type RunQuery = (text: string, params?: unknown[]) => Promise<{ rows: Row[] }>;

/** Runs a scenario on the real tables and leaves no trace of it. */
async function rolledBack(scenario: (run: RunQuery) => Promise<void>): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await scenario((text, params) => client.query(text, params));
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

async function addPlace(run: RunQuery, id: string, values: Row): Promise<void> {
  const row: Row = {
    id, name_key: id, name: "QA", description_key: id, description: "QA", category: "culture", rating: 0, price: "",
    duration: "", image: "", lat: 53.9, lng: 27.56, is_active: true, content_status: "published", source_reference: "qa", ...values,
  };
  const columns = Object.keys(row);
  await run("DELETE FROM location_catalog WHERE id=$1", [id]);
  await run(
    `INSERT INTO location_catalog(${columns.join(",")}) VALUES(${columns.map((_, index) => `$${index + 1}`).join(",")})`,
    Object.values(row),
  );
}

/** A start of the worker adds missing places and never rewrites a stored one. */
async function editedPlacesSurvive(): Promise<void> {
  const [editedId, copiedId] = TOP_BELARUS_ATTRACTIONS.map((place) => place.id).filter((id) => id in ATTRACTION_TRANSLATIONS).slice(1, 3) as [string, string];
  const before = await query<Row>("SELECT * FROM location_catalog WHERE id = ANY($1::text[])", [[editedId, copiedId]]);
  try {
    await query(
      `UPDATE location_catalog SET name='Правка',name_ru='Правка',description='Текст редактора',description_ru='Текст редактора',
         description_be='Тэкст рэдактара',price='12 BYN',working_hours='10:00-12:00',lat=54.1234,lng=27.4321,city='Город',
         duration='3 часа',duration_minutes=180 WHERE id=$1`,
      [editedId],
    );
    // The state that the former seed left behind: Russian text in every translated column.
    await query(
      `UPDATE location_catalog SET name_be=name_ru,name_zh=name_ru,description_be=description_ru,description_zh='编辑的文字',
         locale_fallbacks=ARRAY['be','zh'] WHERE id=$1`,
      [copiedId],
    );
    const edited = await queryOne<Row>("SELECT * FROM location_catalog WHERE id=$1", [editedId]);
    await seedLocationCatalog();
    assert.deepEqual(await queryOne("SELECT * FROM location_catalog WHERE id=$1", [editedId]), edited, "seed rewrote an edited place");

    const healed = await queryOne<Row>("SELECT name_be,name_zh,description_be,description_zh,locale_fallbacks FROM location_catalog WHERE id=$1", [copiedId]);
    const translation = ATTRACTION_TRANSLATIONS[copiedId]!;
    assert.deepEqual(healed, {
      name_be: translation.nameBe, name_zh: translation.nameZh,
      description_be: translation.descriptionBe, description_zh: "编辑的文字", locale_fallbacks: [],
    }, "only exact Russian copies are replaced by the translation");

    await query("DELETE FROM location_catalog WHERE id=$1", [copiedId]);
    await seedLocationCatalog();
    const added = await queryOne<Row>("SELECT name_zh,content_status,is_active FROM location_catalog WHERE id=$1", [copiedId]);
    assert.deepEqual(added, { name_zh: translation.nameZh, content_status: "published", is_active: true }, "a missing place is added with its translations");
  } finally {
    await query("DELETE FROM location_catalog WHERE id = ANY($1::text[])", [[editedId, copiedId]]);
    for (const row of before) {
      const columns = Object.keys(row);
      await query(
        `INSERT INTO location_catalog(${columns.join(",")}) SELECT ${columns.join(",")} FROM jsonb_populate_record(NULL::location_catalog, $1::jsonb)`,
        [JSON.stringify(row)],
      );
    }
  }
}

/** Every public list of the catalog holds the published place and none of its hidden neighbours. */
async function onlyPublishedPlacesAreGiven(): Promise<void> {
  const ids = [sentinelId, ...hiddenIds];
  const server = express().use(express.json()).use("/catalog", catalogRouter).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const shown = async (path: string, body?: unknown) => {
    const answer = await fetch(origin + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    assert.equal(answer.status, 200, path);
    const { items } = await answer.json() as { items: { id: string }[] };
    return items.map((item) => item.id).filter((id) => ids.includes(id));
  };
  try {
    for (const [name, found] of [
      ["places by id", await shown(`/catalog?ids=${ids.join(",")}`)],
      ["search", await shown("/catalog?q=QA%20preservation&limit=48")],
      ["places along a route", await shown("/catalog/route-suggestions", { routeSegments: [[[53.89, 27.55], [53.91, 27.57]]], radiusKm: 5 })],
    ] as const) assert.deepEqual(found, [sentinelId], name);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function visibilityRules(): Promise<void> {
  await rolledBack(async (run) => {
    const visible = async () => (await run(
      `SELECT lc.id FROM location_catalog lc
       WHERE lc.id LIKE 'qa-rule-%' AND lc.is_active AND lc.content_status='published' AND ${PUBLIC_TOURIST_CANONICAL_SQL} ORDER BY lc.id`,
    )).rows.map((row) => row.id);
    const photo = (id: string) => run(
      `INSERT INTO location_catalog_photos(catalog_id,webp,width,height,byte_size,content_hash,is_approved)
       VALUES($1,'\\x00',900,600,1,$1,true)`,
      [id],
    );
    await addPlace(run, "qa-rule-a", { name: "Костёл, д. Проба", lat: 53.91111, lng: 27.51111 });
    await addPlace(run, "qa-rule-b", { name: "Костёл д. Проба", lat: 53.91112, lng: 27.51112 });
    await addPlace(run, "qa-rule-school", { name: "Старая школа ремёсел", lat: 53.8, lng: 27.4 });
    assert.deepEqual(await visible(), ["qa-rule-a"], "equal rows show the smaller id, a school is not a tourist place by default");
    await photo("qa-rule-b");
    assert.deepEqual(await visible(), ["qa-rule-b"], "the row with an approved photo represents the place");
    await run("UPDATE location_catalog SET moderated_at=now() WHERE id='qa-rule-school'");
    assert.deepEqual(await visible(), ["qa-rule-b", "qa-rule-school"], "a place checked by a moderator is shown whatever its name is");
  });
}

/** The corrections of migration 120 on rows in the state of an older release. */
async function contentCorrections(): Promise<void> {
  const migration = readFileSync(new URL("../migrations/120_catalog_content_corrections.sql", import.meta.url), "utf8");
  await rolledBack(async (run) => {
    const place = async (id: string) => (await run("SELECT * FROM location_catalog WHERE id=$1", [id])).rows[0]!;
    const kept = "manual-table-v2-113-костел-святой-анны-в-мосаре";
    await addPlace(run, "qa-fix-text", {
      description: "Старый парк. Город: Мир. Область: Гродненская область. Лучший сезон: май–сентябрь.",
      description_ru: "Старый парк. Город: Мир. Область: Гродненская область. Лучший сезон: май–сентябрь.",
      description_be: "Стары парк. Горад: Мір. Вобласць: Гродзенская вобласць. Найлепшы сезон: май–верасень.",
      description_en: "An old park of the 16&deg; line. City: Mir. Region: Grodno Region.",
      description_zh: "古老的公园。城市：米尔；地区：格罗德诺州。",
      duration: "1,5-2,5 часа", duration_minutes: 300,
    });
    await addPlace(run, "qa-fix-edited", { description: "Город: здесь начинается маршрут.", duration: "1,5-2,5 часа", duration_minutes: 90 });
    await addPlace(run, "strusto-lake-braslav-vitebskaya-oblast", { lat: 55.6625, lng: 27.034444 });
    await addPlace(run, "mount-mayak-braslav-vitebskaya-oblast", { lat: 55.71, lng: 27.05 });
    await addPlace(run, "event-2024-001-qa", { city: "г.п. Мир, замок", region: "г.п. Мир, замок", theme_tags: ["calendar-event"] });
    await addPlace(run, "qa-fix-estate", {
      name: "Агроэкоусадьба", name_ru: "Агроэкоусадьба", name_be: "Аграэкасядзіба", name_en: "Rural Guest Estate", name_zh: "乡村生态民宿", city: "Нарочь",
    });
    await addPlace(run, kept, { name: "Костёл Святой Анны", lat: 55.2262, lng: 27.4668, theme_tags: ["church"] });
    await addPlace(run, "official-mosar-st-anne", { name: "Костёл в Мосаре", lat: 55.2263, lng: 27.4669, theme_tags: ["top"], photo_approved: true, photo_attribution: "QA" });
    await run(
      `INSERT INTO location_catalog_photos(catalog_id,webp,width,height,byte_size,content_hash,is_approved)
       VALUES('official-mosar-st-anne','\\x00',900,600,1,'qa',true)`,
    );
    await run(
      `INSERT INTO location_catalog_sources(catalog_id,source_name,source_url,source_type,is_primary)
       VALUES('official-mosar-st-anne','QA','https://example.test/mosar','official',true)`,
    );

    await run(migration);

    const text = await place("qa-fix-text");
    assert.deepEqual(
      [text.description, text.description_ru, text.description_be, text.description_en, text.description_zh, text.duration_minutes],
      ["Старый парк.", "Старый парк.", "Стары парк.", "An old park of the 16° line.", "古老的公园。", 120],
    );
    const edited = await place("qa-fix-edited");
    assert.deepEqual([edited.description, edited.duration_minutes], ["Город: здесь начинается маршрут.", 90], "an edited row stays");
    assert.equal(Number((await place("strusto-lake-braslav-vitebskaya-oblast")).lat), 55.7);
    assert.equal(Number((await place("mount-mayak-braslav-vitebskaya-oblast")).lat), 55.71, "a point set by an editor stays");
    const event = await place("event-2024-001-qa");
    assert.deepEqual([event.city, event.region, event.address], ["Мир", "Гродненская область", "г.п. Мир, замок"]);
    const estate = await place("qa-fix-estate");
    assert.deepEqual(
      [estate.name_ru, estate.name_be, estate.name_en, estate.name_zh],
      ["Агроэкоусадьба, Нарочь", "Аграэкасядзіба, Нарач", "Rural Guest Estate, Narach", "乡村生态民宿（纳罗奇）"],
    );

    const otherRegions = await run(
      `SELECT place.id FROM legacy_attractions place
       JOIN (VALUES
         ('Брестская область', 'Брэсцкая вобласць', 'Brest Region', '布列斯特州'),
         ('Витебская область', 'Віцебская вобласць', 'Vitebsk Region', '维捷布斯克州'),
         ('Гомельская область', 'Гомельская вобласць', 'Gomel Region', '戈梅利州'),
         ('Гродненская область', 'Гродзенская вобласць', 'Grodno Region', '格罗德诺州'),
         ('Минская область', 'Мінская вобласць', 'Minsk Region', '明斯克州'),
         ('Могилёвская область', 'Магілёўская вобласць', 'Mogilev Region', '莫吉廖夫州')
       ) AS label(ru, be, en, zh) ON label.ru = place.region
       WHERE strpos(place.descriptions->>'ru', label.ru) = 0 OR strpos(place.descriptions->>'be', label.be) = 0
          OR strpos(place.descriptions->>'en', label.en) = 0 OR strpos(place.descriptions->>'zh', label.zh) = 0`,
    );
    assert.deepEqual(otherRegions.rows, [], "a place of the first planner names its own region in every language");

    const survivor = await place(kept);
    const archived = await place("official-mosar-st-anne");
    assert.deepEqual([survivor.theme_tags, survivor.photo_approved, survivor.photo_attribution], [["church", "top"], true, "QA"]);
    assert.deepEqual([archived.is_active, archived.content_status, archived.source_reference], [false, "archived", `MERGED_INTO:${kept}`]);
    assert.equal((await run("SELECT 1 FROM location_catalog_sources WHERE catalog_id=$1", [kept])).rows.length, 1);

    const snapshot = async () => (await run("SELECT to_jsonb(lc) AS row FROM location_catalog lc ORDER BY id")).rows;
    const first = await snapshot();
    await run("DROP TABLE merged_places");
    await run(migration);
    assert.deepEqual(await snapshot(), first, "a second run changes nothing");
  });
}

/** Reading the news and restarting the worker keep an article as the editor left it. */
async function editedNewsSurvive(): Promise<void> {
  const before = await query<Row>("SELECT * FROM news_articles");
  const server = express().use("/api/news", newsRouter).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/news`;
  try {
    await seedNewsArticles();
    const [hidden, edited] = (await query<{ id: string }>("SELECT id FROM news_articles WHERE is_published ORDER BY id LIMIT 2")).map((row) => row.id);
    await query("UPDATE news_articles SET is_published=false WHERE id=$1", [hidden]);
    await query("UPDATE news_articles SET title='Заголовок редактора',position=-5 WHERE id=$1", [edited]);
    for (const start of [async () => undefined, seedNewsArticles]) {
      await start();
      assert.equal((await fetch(`${base}/${hidden}`)).status, 404, "a hidden article stays hidden");
      const list = await (await fetch(base)).json() as { id: string; title: string }[];
      assert.ok(!list.some((article) => article.id === hidden), "a hidden article is not in the list");
      assert.equal(list[0]?.title, "Заголовок редактора", "an edited article keeps its text and place, a smaller number is higher");
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await query("DELETE FROM news_articles");
    for (const row of before) {
      await query("INSERT INTO news_articles SELECT * FROM jsonb_populate_record(NULL::news_articles, $1::jsonb)", [JSON.stringify(row)]);
    }
  }
}

/** The order of the feed stays when its numbers change direction, and an editor's number is kept. */
async function newsNumbersTurned(): Promise<void> {
  const migration = readFileSync(new URL("../migrations/123_news_order.sql", import.meta.url), "utf8");
  await rolledBack(async (run) => {
    const order = async (direction: string) =>
      (await run(`SELECT id, position FROM news_articles ORDER BY position ${direction}`)).rows;
    await run("DELETE FROM news_articles");
    for (const [id, position] of [
      ["7-places", 70], ["top-10-sanatoriums", 60], ["with-kids", 50], ["glamping-a-frame", 40],
      ["gastro-guide", 5], ["cycling-routes", 20], ["castle-ghosts", 10],
    ]) {
      await run("INSERT INTO news_articles(id,tag,title,summary,image,position) VALUES($1,'QA','QA','QA','/qa.webp',$2)", [id, position]);
    }
    const before = (await order("DESC")).map((row) => row.id).filter((id) => id !== "gastro-guide");
    await run(migration);
    const after = await order("ASC");
    assert.deepEqual(after[0], { id: "gastro-guide", position: 5 });
    assert.deepEqual(after.slice(1).map((row) => row.id), before);
    await run(migration);
    assert.deepEqual(await order("ASC"), after, "a second run changes nothing");
  });
}

/** A stored photo is kept by browsers for good, a replaced one reaches them under another address. */
async function replacedPhotoIsShown(): Promise<void> {
  const id = "qa-photo-replaced";
  const server = express().use("/api/locations/catalog", catalogRouter).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const store = (webp: string, hash: string) => query(
    `INSERT INTO location_catalog_photos(catalog_id,webp,width,height,byte_size,content_hash,attribution,license_code,source_page_url,verified_at,is_approved)
     VALUES($1,$2,900,600,3,$3,'QA','cc-by-4.0','https://example.com/photo',now(),true)
     ON CONFLICT(catalog_id) DO UPDATE SET webp=EXCLUDED.webp,content_hash=EXCLUDED.content_hash`,
    [id, Buffer.from(webp), hash.repeat(64)],
  );
  // The list of places is remembered for a moment, so every reading asks in its own way.
  const address = async (attempt: string) => {
    const list = await (await fetch(`${origin}/api/locations/catalog?ids=${id},${attempt}`)).json() as { items: { image: string }[] };
    return list.items[0]!.image;
  };
  try {
    await addPlace((text, params) => pool.query(text, params), id, { name: "Фото" });
    await store("one", "a");
    const first = await address("first");
    const shown = await fetch(origin + first);
    assert.equal(await shown.text(), "one");
    assert.match(shown.headers.get("cache-control")!, /immutable/, "the address of one file may be kept for good");

    await store("two", "b");
    const second = await address("second");
    assert.notEqual(second, first, "a replaced photo has another address");
    assert.equal(await (await fetch(origin + second)).text(), "two");

    // Saved routes hold the address without a version, an open page the one of the previous photo.
    for (const path of [`/api/locations/catalog/${id}/photo.webp`, first]) {
      const current = await fetch(origin + path);
      assert.equal(await current.text(), "two");
      assert.doesNotMatch(current.headers.get("cache-control")!, /immutable/, "such an address is checked again");
      const checked = await fetch(origin + path, { headers: { "if-none-match": current.headers.get("etag")! } });
      assert.deepEqual([checked.status, checked.headers.get("cache-control")], [304, current.headers.get("cache-control")]);
    }

    // The worker has been downloading a photo for this place while an editor stored one.
    const downloaded = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).webp().toBuffer();
    const rights = { attribution: "QA", licenseCode: "cc-by-4.0", sourcePageUrl: "https://example.com/photo", verifiedAt: new Date() };
    assert.equal(await importCatalogPhotoFromWebp(id, downloaded, "https://example.com/late.webp", rights, { onlyMissing: true }), true);
    assert.equal(await (await fetch(origin + second)).text(), "two", "the photo of the editor stays");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await query("DELETE FROM location_catalog WHERE id=$1", [id]);
  }
}

/** Addresses that do not answer hold up neither the places after them nor the end of the pass. */
async function deadPhotoAddresses(): Promise<void> {
  const ids = Array.from({ length: 14 }, (_, index) => `qa-photo-dead-${String(index).padStart(2, "0")}`);
  const { warn, log } = console;
  const warnings: string[] = [];
  console.warn = (...parts: unknown[]) => void warnings.push(parts.join(" "));
  console.log = () => {};
  try {
    for (const id of ids) {
      await addPlace((text, params) => pool.query(text, params), id, {
        name: id, image: `https://${id}.invalid/photo.jpg`, photo_approved: true, photo_attribution: "QA",
        photo_license_code: "cc-by-4.0", photo_source_url: "https://example.com/photo", photo_verified_at: new Date(),
      });
    }
    assert.deepEqual(await syncCatalogPhotos(), { imported: 0, failed: ids.length });
    for (const id of ids) assert.equal(warnings.filter((line) => line.includes(id)).length, 1, `${id} is tried once in a pass`);
  } finally {
    Object.assign(console, { warn, log });
    await query("DELETE FROM location_catalog WHERE id=ANY($1::text[])", [ids]);
  }
}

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
       ) VALUES($1,$1,$3,$1,'QA hidden catalog row','culture',0,'','','',53.9,27.56,true,$2,$1)
       ON CONFLICT(id) DO UPDATE SET content_status=EXCLUDED.content_status,is_active=true`,
      [id, status, `QA preservation ${status}`],
    );
  }
  await onlyPublishedPlacesAreGiven();

  // The canonical place is hidden now and still carries the mark it had while it was public.
  await query("UPDATE location_catalog SET rag_status='indexed',rag_indexed_at=now() WHERE id=$1", [hiddenIds[0]]);
  // Without vectors: the status does not depend on them, and the test needs no provider.
  delete process.env.OPENROUTER_API_KEY;
  await indexKnowledgeBase();
  const ragState = await query<{ id: string; rag_status: string; dated: boolean; chunks: number }>(
    `SELECT l.id,l.rag_status,l.rag_indexed_at IS NOT NULL AS dated,
            (SELECT count(*)::int FROM knowledge_chunks k WHERE k.source='location_catalog' AND k.source_id=l.id) AS chunks
     FROM location_catalog l WHERE l.id = ANY($1::text[]) ORDER BY l.id`,
    [[sentinelId, ...hiddenIds, canonicalId]],
  );
  assert.deepEqual(
    Object.fromEntries(ragState.map((row) => [row.id, [row.rag_status, row.dated, row.chunks]])),
    {
      [sentinelId]: ["indexed", true, 1],
      [hiddenIds[0]!]: ["pending", false, 0],
      [hiddenIds[1]!]: ["pending", false, 0],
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
  const migration = readFileSync(new URL("../migrations/129_catalog_category_groups.sql", import.meta.url), "utf8");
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

  await editedPlacesSurvive();
  await visibilityRules();
  await contentCorrections();
  await editedNewsSurvive();
  await newsNumbersTurned();
  await replacedPhotoIsShown();
  await deadPhotoAddresses();

  console.log("Catalog database contracts: seed idempotency, preservation, corrections, news, photos, index status and category groups passed");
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
    await query("DELETE FROM location_catalog WHERE id=$1", [canonicalId]);
    await seedLocationCatalog();
  }
  await pool.end();
}
