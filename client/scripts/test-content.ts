/** Texts that editors keep: the news list, the journal, the CMS defaults and the catalog labels. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import type { Payload } from "payload";
import { articles, type Article } from "../src/landing/data/articles";
import { isArticleTooLong } from "../src/data/blogPosts";
import { articleToNewsItem, mergeArticles, newsItemsFromRows, postToArticle, type NewsRow } from "../src/lib/articleFeed";
import { articleReadingTime, publicBlogPost } from "../src/lib/blogPostRows";
import { contentSlug, slugFromParam } from "../src/lib/contentSlug";
import { catalogLocalizedCityLabel, catalogLocalizedMeta } from "../src/lib/catalogLocalization";
import { openContentSeedLog } from "../src/payload/lib/contentSeedLog";
import { BlogPosts } from "../src/payload/collections/BlogPosts";
import { LandingEvents } from "../src/payload/collections/LandingEvents";
import {
  BUNDLED_TEXT_DESCRIPTION,
  isOutdatedBundledCopy,
  isRetiredBundledCopy,
  renamedLinkLabels,
} from "../src/payload/lib/siteTextPolicy";

// The interface texts behind this module are loaded with require(), as the bundler does.
Object.assign(globalThis, { require: createRequire(new URL("../src/i18n/messages.ts", import.meta.url)) });
const { localizeArticle } = await import("../src/i18n/publicContent");

let passed = 0;
async function test(name: string, run: () => void | Promise<void>) {
  await run();
  passed += 1;
  console.log(`PASS ${name}`);
}

const [first, second] = articles as [Article, Article];
const inEnglish = (article: Article) => localizeArticle(article, "en");
/** The row that the server seeds from a bundled article. */
const storedRow = (article: Article, values: Partial<NewsRow> = {}): NewsRow => {
  const { desc } = articleToNewsItem(article);
  return { id: article.id, tag: article.tag, title: article.title, desc, image: article.image, body: [desc], ...values };
};
const cmsArticle = (id: string): Article => ({
  id, tag: "routes", title: "Заголовок из CMS", image: "/cms.webp", content: [{ type: "paragraph", text: "Текст из CMS" }], fromCms: true,
});

await test("a CMS post joins the bundled articles and replaces only its own one", () => {
  const added = mergeArticles([cmsArticle("new-post")], articles);
  assert.deepEqual(added.map((article) => article.id), ["new-post", ...articles.map((article) => article.id)]);
  const replaced = mergeArticles([cmsArticle(first.id)], articles);
  assert.equal(replaced.length, articles.length);
  assert.equal(replaced.find((article) => article.id === first.id)?.title, "Заголовок из CMS");
});
await test("the bundled translation never covers the text of the CMS", () => {
  assert.notEqual(inEnglish(first).title, first.title);
  assert.equal(inEnglish(cmsArticle(first.id)).title, "Заголовок из CMS");
});
await test("the news list holds the articles of the server in its order", () => {
  const items = newsItemsFromRows([storedRow(second), storedRow(first)], articles, inEnglish);
  assert.deepEqual(items.map((item) => item.id), [second.id, first.id], "a hidden article is absent");
  assert.deepEqual(items[1], articleToNewsItem(inEnglish(first)), "an unchanged article is translated");
});
await test("a field edited in the news admin is shown in every language", () => {
  const [item] = newsItemsFromRows(
    [storedRow(first, { title: "Новый заголовок", desc: "Новое описание", image: "/new.webp" })], articles, inEnglish,
  );
  assert.equal(item!.title, "Новый заголовок");
  assert.equal(item!.desc, "Новое описание");
  assert.equal(item!.image, "/new.webp");
  assert.equal(item!.tag, inEnglish(first).tag, "the untouched field keeps its translation");
  assert.ok(item!.content.some((block) => block.text === "Новое описание"));
  assert.equal(item!.content.length, first.content.length);
});
await test("an article created by an administrator is readable", () => {
  const created: NewsRow = { id: "news-1", tag: "Афиша", title: "Своя новость", desc: "Кратко", image: "/a.webp", body: [] };
  assert.deepEqual(newsItemsFromRows([created], articles, inEnglish)[0]?.content, [{ type: "paragraph", text: "Кратко" }]);
  assert.deepEqual(
    newsItemsFromRows([{ ...created, body: ["Абзац 1", "Абзац 2"] }], articles, inEnglish)[0]?.content.map((block) => block.text),
    ["Абзац 1", "Абзац 2"],
  );
});

await test("an address keeps the letters of every site language and opens as it is stored", () => {
  assert.equal(contentSlug("Свята ў Мінску"), "свята-ў-мінску");
  assert.equal(contentSlug("Падарожжа ў Нясвіж і Мір!"), "падарожжа-ў-нясвіж-і-мір");
  assert.equal(contentSlug("  Ёлка: 5 идей  "), "елка-5-идей");
  assert.equal(contentSlug("白俄罗斯 Guide"), "白俄罗斯-guide");
  assert.equal(contentSlug("Браслаўскі край".normalize("NFD")), "браслаўскі-край");
  assert.equal(contentSlug("!!!"), "");
  assert.equal(contentSlug("я".repeat(200)).length, 80);
  for (const slug of ["чудесный-отдых-на-нарочи-m1abc", "castle-ghosts", "100%"]) {
    assert.equal(slugFromParam(slug === "100%" ? slug : encodeURIComponent(slug)), slug);
  }
});
type Hook = (args: { data: Record<string, unknown>; originalDoc?: Record<string, unknown> }) => Record<string, unknown>;
await test("the CMS gives an article and an event an address without holes", () => {
  const article = (BlogPosts.hooks!.beforeChange![0] as unknown as Hook)({ data: { title: "Свята ў Мінску", content: "Текст" } });
  assert.equal(article.slug, "свята-ў-мінску");
  const event = (LandingEvents.hooks!.beforeChange![0] as unknown as Hook)({ data: { title: "Дзень Мінска і вобласці", status: "draft" } });
  assert.equal(event.slug, "дзень-мінска-і-вобласці");
});
await test("the reading time follows the text until an editor sets it", () => {
  const words = (count: number) => Array.from({ length: count }, () => "слово").join(" ");
  const save = BlogPosts.hooks!.beforeChange![0] as unknown as Hook;
  const minutes = (data: Record<string, unknown>, originalDoc?: Record<string, unknown>) => save({ data: { title: "Статья", ...data }, originalDoc }).reading_time;
  assert.equal(minutes({ content: words(2700), reading_time: null }), 15);
  assert.equal(minutes({ content: words(2700) }), 15);
  assert.equal(minutes({ content: words(2700), reading_time: 7 }), 7);
  const stored = { title: "Статья", content: words(2700), reading_time: 15 };
  assert.equal(minutes({ content: words(900), reading_time: 15 }, stored), 5, "the estimate is not a decision of the editor");
  assert.equal(minutes({ content: words(900), reading_time: 7 }, { ...stored, reading_time: 7 }), 7);
  assert.equal(articleReadingTime(null, "城".repeat(3600)), 10);
});
const storedPost = {
  id: 12, slug: "мой-маршрут-m1", title: "Мой маршрут", excerpt: "Коротко", content: "## День 1\n\nПишчаловский замок", category: "routes",
  tags: "Минск, замки", source_locale: "ru", reading_time: null, published_at: "2026-10-01T10:00:00.000Z",
  submitted_by_name: "Автор", submitted_by_email: "author@example.test", cover_image: "/cover.webp", translations: null,
};
await test("an article is shown in the language it is written in", () => {
  const post = publicBlogPost(storedPost, "ru")!;
  assert.equal(post.readingTime, 2, "an article saved without a reading time gets the estimate");
  assert.ok(!JSON.stringify(post).includes("author@example.test"));
  assert.equal(publicBlogPost(storedPost, "en"), null);
  const article = postToArticle(post, "Маршруты");
  assert.deepEqual([article.id, article.tag], ["мой-маршрут-m1", "Маршруты"]);
  assert.deepEqual(article.content, [{ type: "header", text: "День 1" }, { type: "paragraph", text: "Пишчаловский замок" }]);
  assert.deepEqual(postToArticle({ ...post, content: "Возьмите:\n\n- воду\n- карту" }, "Маршруты").content, [
    { type: "paragraph", text: "Возьмите:" },
    { type: "list", items: ["воду", "карту"] },
  ]);
  assert.deepEqual(postToArticle({ ...post, content: "- воду,\nлучше две бутылки\n- карту\nВсё это есть в городе" }, "Маршруты").content, [
    { type: "list", items: ["воду, лучше две бутылки", "карту Всё это есть в городе"] },
  ], "a line without a dash is not lost");
});
await test("a submitted article is refused when it is longer than the moderators receive", () => {
  const texts = { title: "Т".repeat(120), excerpt: "О".repeat(240), content: ` ${"Т".repeat(12000)} ` };
  assert.equal(isArticleTooLong(texts), false);
  for (const field of ["title", "excerpt", "content"] as const) {
    assert.equal(isArticleTooLong({ ...texts, [field]: `${texts[field].trim()}!` }), true, field);
  }
});

await test("a site text follows the release until an editor changes it", () => {
  const bundled = { value_ru: "Новый текст", value_en: "New text" };
  assert.equal(isOutdatedBundledCopy({ value_ru: "Старый текст", value_en: "New text", updated_by: null }, bundled), true);
  assert.equal(isOutdatedBundledCopy({ ...bundled, updated_by: null }, bundled), false);
  assert.equal(isOutdatedBundledCopy({ value_ru: "Правка", value_en: "New text", updated_by: "editor@example.test" }, bundled), false);
});
await test("a text that left the release leaves the CMS unless an editor changed it", () => {
  const bundledKeys = new Set(["subscription.tierBenefits.paid.0"]);
  const copy = { key: "subscription.tierBenefits.paid.3", description: BUNDLED_TEXT_DESCRIPTION, updated_by: null };
  assert.equal(isRetiredBundledCopy(copy, bundledKeys), true);
  assert.equal(isRetiredBundledCopy({ ...copy, key: "subscription.tierBenefits.paid.0" }, bundledKeys), false);
  assert.equal(isRetiredBundledCopy({ ...copy, updated_by: "editor@example.test" }, bundledKeys), false);
  assert.equal(isRetiredBundledCopy({ ...copy, description: "Свой текст" }, bundledKeys), false, "not a bundled copy");
});
await test("a link of the CMS follows the new name of its page unless an editor named it", () => {
  const bundled = { label_ru: "Условия использования", label_en: "Terms of Service", label_zh: "" };
  const seeded = { href: "/terms", label_ru: "Правила пользования", label_en: "Terms of Use", label_zh: "服务条款" };
  assert.deepEqual(renamedLinkLabels(seeded, bundled), { label_ru: "Условия использования", label_en: "Terms of Service" });
  assert.deepEqual(renamedLinkLabels({ ...seeded, ...bundled }, bundled), {});
  assert.deepEqual(renamedLinkLabels({ ...seeded, label_ru: "Наши правила" }, bundled), { label_en: "Terms of Service" });
  assert.deepEqual(renamedLinkLabels({ ...seeded, href: "/privacy" }, bundled), {});
  assert.deepEqual(
    renamedLinkLabels(
      { href: "/privacy", label_ru: "Политика конфиденциальности", label_be: "Палітыка прыватнасці" },
      { label_ru: "Политика конфиденциальности", label_be: "Палітыка канфідэнцыяльнасці" },
    ),
    { label_be: "Палітыка канфідэнцыяльнасці" },
  );
});
await test("a default record is offered once", async () => {
  const stored = new Set<string>(["link:header:/planner"]);
  const pool = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith("INSERT")) stored.add(String(params[0]));
      return { rows: [...stored].map((seed_key) => ({ seed_key })) };
    },
  };
  const payload = { db: { pool } } as unknown as Payload;
  const created: string[] = [];
  const release = async () => {
    const log = await openContentSeedLog(payload);
    for (const [key, exists] of [["link:header:/planner", false], ["page:about:ru", true], ["media:hero", false]] as const) {
      await log.offer(key, exists, async () => created.push(key));
    }
  };
  await release();
  assert.deepEqual(created, ["media:hero"], "a deleted default stays deleted, a present one is not doubled");
  await release();
  assert.deepEqual(created, ["media:hero"], "the next release creates nothing");
  assert.ok(stored.has("page:about:ru"));
});
await test("a default whose creation failed is offered again", async () => {
  const stored = new Set<string>();
  const pool = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith("INSERT")) stored.add(String(params[0]));
      return { rows: [...stored].map((seed_key) => ({ seed_key })) };
    },
  };
  const log = await openContentSeedLog({ db: { pool } } as unknown as Payload);
  await assert.rejects(log.offer("page:help:ru", false, async () => { throw new Error("storage is down"); }));
  assert.equal(stored.size, 0);
});

await test("durations and cities of the catalog have labels in every language", () => {
  const place = { id: "x", duration: " 2-3 часа ", city: "Коссово" };
  for (const locale of ["en", "be", "zh"]) {
    assert.notEqual(catalogLocalizedMeta(place, "duration", locale), "2-3 часа", locale);
    assert.doesNotMatch(catalogLocalizedMeta(place, "duration", locale), /часа/, locale);
  }
  assert.equal(catalogLocalizedMeta(place, "duration", "ru"), "2-3 часа");
  assert.equal(catalogLocalizedCityLabel("Коссово", "zh"), "科萨瓦");
  const hours = (locale: string) => catalogLocalizedMeta({ id: "x", workingHours: "24/7 hotel reception" }, "workingHours", locale);
  assert.equal(hours("ru"), "Круглосуточная стойка регистрации отеля", "a term stored in English");
  assert.equal(hours("en"), "24/7 hotel reception");
});

console.log(`Content: ${passed} checks passed`);
