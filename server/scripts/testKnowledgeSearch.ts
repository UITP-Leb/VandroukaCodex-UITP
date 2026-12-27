/**
 * What Alesya finds for a question, and what is left of the search and of its index when the provider
 * of vectors or the web fails. Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

process.env.OPENROUTER_API_KEY = "knowledge-search-test";
delete process.env.OPENROUTER_BASE_URL;
delete process.env.TAVILY_API_KEY;
process.env.RAG_EMBEDDING_BATCH_SIZE = "32";
delete process.env.RAG_WEB_THRESHOLD;

const { AI_GUIDE_USER_EMAIL, AI_GUIDE_USER_ID } = await import("../src/constants/aiGuide.js");
const { completeKnowledgeIndex } = await import("../src/background/tasks.js");
const { pool, query, queryOne } = await import("../src/db.js");
const { indexKnowledgeBase } = await import("../src/rag/indexer.js");
const { allGuideChunks } = await import("../src/rag/knowledgeArticles.js");
const { retrieveRagContext } = await import("../src/rag/retriever.js");
const { retrieveRoutePlacesOnly } = await import("../src/rag/routePlaces.js");
const { inferRagMetadataFilters, searchKnowledge } = await import("../src/rag/search.js");
const { ensureAiGuideUser } = await import("../src/seeds/aiGuideUser.js");
const { seedLocationCatalog } = await import("../src/seeds/locationCatalog.js");

type Provider = "answers" | "refuses" | "breaks" | "silent";
let vectors: Provider = "answers";
let web: Provider = "breaks";
let vectorRequests = 0;
let webRequests = 0;
/** Portions of texts that the provider still answers before it breaks. */
let portionsLeft = Infinity;

/** Texts with the same beginnings of words are near each other. */
function vectorOf(text: string): number[] {
  const vector = new Array<number>(1536).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
    let hash = 7;
    for (const letter of word.slice(0, 5)) hash = (hash * 31 + letter.codePointAt(0)!) % 1536;
    vector[hash]! += 1;
  }
  const length = Math.hypot(...vector) || 1;
  return vector.map((value) => value / length);
}

const never = (signal?: AbortSignal | null) => new Promise<never>((_, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  // A request without a limit would hang the test, so it fails after a while.
  const guard = setTimeout(() => reject(new Error("the request has no time limit")), 30_000);
  signal?.addEventListener("abort", () => { clearTimeout(guard); reject(signal.reason); });
});

const warn = console.warn;
const log = console.log;
console.warn = () => {};
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("/embeddings")) {
    vectorRequests += 1;
    const texts = (JSON.parse(String(init?.body)) as { input: string[] }).input;
    if (vectors === "silent") return never(init?.signal);
    if (vectors === "breaks" || portionsLeft <= 0) throw new TypeError("fetch failed");
    if (vectors === "refuses") return Response.json({ error: "Insufficient credits" }, { status: 402 });
    portionsLeft -= 1;
    return Response.json({ data: texts.map((text, index) => ({ index, embedding: vectorOf(text) })) });
  }
  webRequests += 1;
  if (web === "silent") return never(init?.signal);
  if (web === "breaks") throw new TypeError("fetch failed");
  if (url.includes("list=search")) return Response.json({ query: { search: [{ title: "Несвижский замок" }] } });
  if (url.includes("/page/summary/")) {
    return Response.json({
      title: "Несвижский замок", extract: "Билет стоит 15 BYN.",
      content_urls: { desktop: { page: "https://ru.wikipedia.org/wiki/Nesvizh" } },
    });
  }
  return Response.json({});
}) as typeof fetch;

const counts = async () => (await queryOne<{ chunks: number; vectors: number; places: number; indexed: number }>(
  `SELECT (SELECT count(*)::int FROM knowledge_chunks) AS chunks,
          (SELECT count(*)::int FROM knowledge_chunks WHERE embedding IS NOT NULL) AS vectors,
          (SELECT count(*)::int FROM knowledge_chunks WHERE source='location_catalog') AS places,
          (SELECT count(*)::int FROM location_catalog WHERE rag_status='indexed') AS indexed`,
))!;
const articleOf = (hit?: { metadata?: Record<string, unknown> }) => hit?.metadata?.articleId;
const runScript = (name: string, env: Record<string, string> = {}) => new Promise<{ code: number; output: string }>((resolve) => {
  execFile(
    process.execPath,
    ["--import", "./node_modules/tsx/dist/loader.mjs", `scripts/${name}`],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, ...env } },
    (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, output: `${stdout}${stderr}` }),
  );
});

const chunksBefore = await query<Record<string, unknown>>("SELECT * FROM knowledge_chunks");
const ragBefore = await query("SELECT id,rag_status,rag_indexed_at FROM location_catalog");
const guideBefore = await query<{ id: string; password_hash: string }>("SELECT id,password_hash FROM users WHERE email=$1", [AI_GUIDE_USER_EMAIL]);

try {
  // ── The index is written in portions and says what is missing ──
  await seedLocationCatalog();
  await query("DELETE FROM knowledge_chunks");
  await query("UPDATE location_catalog SET rag_status='pending',rag_indexed_at=NULL");
  console.log = () => {};
  portionsLeft = 2;
  const broken = await indexKnowledgeBase();
  let state = await counts();
  assert.equal(state.vectors, 64, "the portions that were paid for stay");
  assert.equal(state.chunks, broken.indexed, "texts without a vector are found by their words");
  assert.equal(broken.missing, state.chunks - 64);
  assert.equal(state.indexed, 64, "a place without a vector is not reported as indexed");

  portionsLeft = Infinity;
  vectors = "refuses";
  assert.equal((await indexKnowledgeBase()).missing, broken.missing);
  assert.equal((await counts()).indexed, 64);
  const refused = await runScript("checkPgvectorRag.ts");
  assert.notEqual(refused.code, 0, "the check of the index notices texts without vectors");
  assert.match(refused.output, /64 of \d+ chunks have a vector/);

  // The worker comes back by itself.
  const incomplete = completeKnowledgeIndex(50);
  await incomplete;
  vectors = "answers";
  for (let wait = 0; wait < 100 && (await counts()).vectors < state.chunks; wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  for (let wait = 0; wait < 50 && (await counts()).indexed < state.places; wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  state = await counts();
  assert.equal(state.vectors, state.chunks, "the index is finished without a restart");
  assert.equal(state.indexed, state.places);
  assert.equal((await indexKnowledgeBase()).missing, 0);
  assert.equal((await runScript("checkPgvectorRag.ts")).code, 0);
  await query("DELETE FROM knowledge_chunks WHERE id=(SELECT id FROM knowledge_chunks WHERE source='location_catalog' LIMIT 1)");
  assert.notEqual((await runScript("checkPgvectorRag.ts")).code, 0, "a place that is missing in the index is noticed");
  await indexKnowledgeBase();
  await query("DELETE FROM knowledge_chunks WHERE source='location_catalog'");
  assert.notEqual((await runScript("checkPgvectorRag.ts")).code, 0, "an index without places is noticed");
  await indexKnowledgeBase();
  console.log = log;

  // ── A question finds its article whatever words are around ──
  for (const [question, article] of [
    ["Сколько стоит проезд в метро в Минске?", "by-transport"],
    ["обмен валюты в Минске", "by-currency"],
    ["Валюта и оплата: что взять в поездку по Беларуси", "by-currency"],
    ["Белорусская кухня: где попробовать драники, холодник и мачанку", "by-food"],
    ["Когда ехать в Беларусь, если будет комфортный сентябрь", "by-seasons"],
  ] as const) {
    const hits = await searchKnowledge(question);
    assert.ok(hits.slice(0, 3).some((hit) => articleOf(hit) === article), `${question}: ${hits.map((hit) => hit.title).join("; ")}`);
  }
  for (const question of ["Сколько стоит поездка в Гродно", "комфортный отдых", "это будет в июле", "праздник Купалье", "семь дней"]) {
    const { city: _city, region: _region, ...theme } = inferRagMetadataFilters(question);
    assert.deepEqual(theme, {}, `${question} names no theme`);
  }
  assert.deepEqual(inferRagMetadataFilters("форты и крепости").ragCategory, ["military"]);
  assert.deepEqual(inferRagMetadataFilters("куда пойти с детьми").ragCategory, ["entertainment"]);
  assert.deepEqual(inferRagMetadataFilters("музей Янки Купалы").subcategory, ["manor-museum", "house-museum"]);
  assert.deepEqual(inferRagMetadataFilters("музей поездов").subcategory, ["railway-museum"]);

  const [plain, thrifty] = await Promise.all([
    retrieveRoutePlacesOnly("замок", { limit: 20 }), retrieveRoutePlacesOnly("замок эконом победа", { limit: 20 }),
  ]);
  assert.deepEqual(thrifty.map((place) => place.id).sort(), plain.map((place) => place.id).sort(), "«эконом» is not «эко», «победа» is not «еда»");

  // ── The articles are written with one alphabet per word ──
  for (const chunk of allGuideChunks()) {
    const mixed = (`${chunk.title} ${chunk.content}`.match(/\p{L}+/gu) ?? []).filter((word) => /\p{Script=Latin}/u.test(word) && /\p{Script=Cyrillic}/u.test(word));
    assert.deepEqual(mixed, [], chunk.id);
    if (/\d BYN/.test(chunk.content)) assert.match(chunk.content, /записаны в \p{L}+ \d{4} года/u, `${chunk.id} says when its prices were written down`);
  }
  vectors = "breaks";
  assert.equal(articleOf((await searchKnowledge("драники")).find((hit) => hit.source === "travel_guide")), "by-food");

  // ── Without the provider of vectors the words still find the place ──
  assert.ok((await searchKnowledge("Мирский замок")).some((hit) => /Мирск/.test(hit.title)));
  vectors = "silent";
  let started = Date.now();
  assert.ok((await searchKnowledge("Мирский замок")).some((hit) => /Мирск/.test(hit.title)));
  assert.ok(Date.now() - started < 5_000, `a silent provider held the answer for ${Date.now() - started} ms`);
  vectors = "answers";

  // ── A slow web does not take away what the catalog has found ──
  web = "silent";
  started = Date.now();
  const slow = await retrieveRagContext("Мирский замок режим работы сегодня");
  assert.ok(Date.now() - started < 8_000, `the web held the answer for ${Date.now() - started} ms`);
  assert.ok(slow.hits.some((hit) => /Мирск/.test(hit.title)));
  assert.equal(slow.webUsed, false);

  process.env.TAVILY_API_KEY = "knowledge-search-test";
  started = Date.now();
  await retrieveRagContext("Мирский замок режим работы сегодня");
  assert.ok(Date.now() - started < 8_000, `the paid search held the answer for ${Date.now() - started} ms`);
  delete process.env.TAVILY_API_KEY;

  // ── The web is asked only when the best own text is weak ──
  web = "answers";
  webRequests = 0;
  const own = await retrieveRagContext("Транспорт по Беларуси: метро, автобусы, трамваи и троллейбусы");
  assert.ok(own.hits.some((hit) => articleOf(hit) === "by-transport"));
  assert.equal(webRequests, 0, "a strong article makes the web unnecessary");
  vectors = "breaks";
  for (const message of ["Привет! Как поживаешь?", "Добрый день! Как настроение?", "спасибо, как дела"]) await retrieveRagContext(message);
  assert.equal(webRequests, 0, "a greeting is not looked up in the web");
  await retrieveRagContext("Привет! Сколько стоит билет в Мирский замок?");
  assert.ok(webRequests > 0, "a question after a greeting is still a question");
  vectors = "answers";

  // ── Passages of web pages answer one question and are not kept ──
  for (const question of ["Сколько стоит билет в Несвижский замок?", "Цена билета в Несвижский замок сегодня"]) {
    const fresh = await retrieveRagContext(question);
    assert.equal(fresh.webUsed, true);
    assert.ok(fresh.hits.some((hit) => hit.source === "web_cache"));
    assert.ok(fresh.hits.some((hit) => hit.source === "location_catalog"), "the catalog stays beside the web");
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await queryOne<{ n: number }>("SELECT count(*)::int AS n FROM knowledge_chunks WHERE source='web_cache'"))!.n, 0);
  await query(
    `INSERT INTO knowledge_chunks(id,source,source_id,title,content,content_hash)
     VALUES('web:qa','web_cache','https://example.test','Несвижский замок','Несвижский замок: билет 15 BYN','qa')`,
  );
  assert.ok((await searchKnowledge("Несвижский замок")).every((hit) => hit.source !== "web_cache"), "an old passage is not a reference text");

  // ── The account of the assistant ──
  const existing = guideBefore[0]?.id;
  if (existing) await query("UPDATE users SET password_hash='$2a$10$usable' WHERE id=$1", [existing]);
  await ensureAiGuideUser();
  await ensureAiGuideUser();
  const account = await queryOne<{ id: string; password_hash: string }>("SELECT id,password_hash FROM users WHERE email=$1", [AI_GUIDE_USER_EMAIL]);
  assert.equal(account?.id, AI_GUIDE_USER_ID);
  assert.equal(account?.password_hash, "!", "the account has no password");
  const other = await new Promise<string>((resolve) => execFile(
    process.execPath,
    ["--import", "./node_modules/tsx/dist/loader.mjs", "--input-type=module", "-e",
      "const { ensureAiGuideUser } = await import('./src/seeds/aiGuideUser.js'); await ensureAiGuideUser().then(() => console.log('silent'), (e) => console.log(e.message)); process.exit(0);"],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, INTERNAL_AI_USER_ID: "b2f60000-0000-4000-8000-000000000002" },
    },
    (_error, stdout, stderr) => resolve(`${stdout}${stderr}`),
  ));
  assert.match(other, new RegExp(`INTERNAL_AI_USER_ID.*${AI_GUIDE_USER_ID}`), "another id is reported instead of being ignored");

  assert.ok(vectorRequests > 0);
  console.log("Knowledge search: articles, failures of the providers, the index and the assistant's account passed");
} finally {
  console.log = log;
  console.warn = warn;
  await query("DELETE FROM knowledge_chunks");
  for (const row of chunksBefore) {
    const columns = Object.keys(row).filter((column) => column !== "search_vector");
    await query(
      `INSERT INTO knowledge_chunks(${columns.join(",")}) SELECT ${columns.join(",")} FROM jsonb_populate_record(NULL::knowledge_chunks, $1::jsonb)`,
      [JSON.stringify(row)],
    );
  }
  await query(
    `UPDATE location_catalog l SET rag_status=b.rag_status,rag_indexed_at=b.rag_indexed_at
     FROM jsonb_to_recordset($1::jsonb) AS b(id text,rag_status text,rag_indexed_at timestamptz) WHERE l.id=b.id`,
    [JSON.stringify(ragBefore)],
  );
  if (guideBefore[0]) await query("UPDATE users SET password_hash=$2 WHERE id=$1", [guideBefore[0].id, guideBefore[0].password_hash]);
  await pool.end();
}
