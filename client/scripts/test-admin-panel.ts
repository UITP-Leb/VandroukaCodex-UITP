/** Behaviour of the admin panel that needs neither a database nor a browser. */
import assert from "node:assert/strict";
import { copyFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateImportMap, getPayload } from "payload";
import { z } from "zod";
import { catalogChangeProblem } from "../src/admin/catalogTaxonomy";
import { csvLine } from "../src/admin/csv";
import { adminRoleLabel } from "../src/admin/rolePolicy";
import { changedTripFields, tripRefusalText } from "../src/admin/tripChange";
import { validationMessage } from "../src/payload/lib/validationMessage";
import { allEvents } from "../src/landing/data/eventsData";
import { publicCmsPage } from "../src/lib/publicCmsPage";
import { validateCmsActionHref, validateRequiredCmsActionHref } from "../src/lib/cmsUrl";
import { adminLoginPath, adminLoginTarget } from "../src/payload/lib/adminLoginRedirect";
import { auditActionLabel, auditSectionLabel } from "../src/payload/lib/auditLabels";
import { formatJsonFieldText, parseJsonFieldText, validateJsonObjectField } from "../src/payload/lib/jsonObjectField";

let passed = 0;
async function test(name: string, run: () => void | Promise<void>) {
  await run();
  passed += 1;
  console.log(`PASS ${name}`);
}

async function main() {
  await test("the committed import map knows every custom component of the admin panel", async () => {
    const { default: configPromise } = await import("../src/payload/payload.config");
    const config = await configPromise;
    const committed = path.resolve("src/app/(payload)/admin/importMap.js");
    const folder = await mkdtemp(path.join(os.tmpdir(), "beltrip-import-map-"));
    try {
      const fresh = path.join(folder, "importMap.js");
      await copyFile(committed, fresh);
      config.admin.importMap.importMapFile = fresh;
      await generateImportMap(config, { force: true, log: false });
      const components = (text: string) =>
        [...text.matchAll(/^ {2}"([^"]+)":/gm)].map((match) => match[1]).sort();
      assert.deepEqual(
        components(await readFile(committed, "utf8")),
        components(await readFile(fresh, "utf8")),
        "Run `npx payload generate:importmap` in client/ and commit the result",
      );
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  // `payload migrate:create` compares the collections with the latest snapshot, so an old one repeats old migrations.
  await test("the latest migration snapshot describes the current collections", async () => {
    const { default: config } = await import("../src/payload/payload.config");
    const payload = await getPayload({ config, disableDBConnect: true, disableOnInit: true });
    const database = payload.db as unknown as {
      migrationDir: string;
      requireDrizzleKit: () => { generateDrizzleJson: (schema: unknown) => Promise<unknown> };
      schema: unknown;
    };
    const names = (await readdir(database.migrationDir)).filter((name) => name.endsWith(".json")).sort();
    const committed = JSON.parse(await readFile(path.join(database.migrationDir, names.at(-1)!), "utf8"));
    const current = JSON.parse(JSON.stringify(await database.requireDrizzleKit().generateDrizzleJson(database.schema)));
    for (const part of ["tables", "enums"]) {
      assert.deepEqual(
        committed[part], current[part],
        "Create the CMS migration with `npx payload migrate:create` in client/: it writes the snapshot next to the migration",
      );
    }
  });

  await test("a refused form names the field and the rule in the language of the panel", () => {
    const schema = z.object({
      description: z.string().trim().min(10),
      nameBe: z.string().max(200).nullable(),
      lat: z.number().min(51.2, "Широта должна быть в границах Беларуси"),
      rating: z.number().max(5),
      category: z.enum(["culture", "food"]),
      name: z.string().min(1),
      image: z.union([z.literal(""), z.string().refine((value) => value.startsWith("https://"), "Некорректный URL изображения")]),
    }).refine((value) => value.name !== value.description, "Название и описание совпадают");
    const valid = { description: "Замок в Мире", nameBe: null, lat: 53, rating: 5, category: "food", name: "Мир", image: "" };
    const problem = (change: object, labels?: Record<string, string>) => {
      const { error } = schema.safeParse({ ...valid, ...change });
      return error ? validationMessage(error, labels) : null;
    };
    assert.equal(problem({}), null);
    assert.equal(problem({ description: "коротко" }), "Описание: не короче 10 символов");
    assert.equal(problem({ nameBe: "а".repeat(201) }), "Название BE: не длиннее 200 символов");
    assert.equal(problem({ lat: 40 }), "Широта должна быть в границах Беларуси");
    assert.equal(problem({ lat: null }), "Широта: укажите число");
    assert.equal(problem({ rating: 6 }), "Рейтинг из 5: не больше 5");
    assert.equal(problem({ category: "other" }), "Основная категория: выберите значение из списка");
    assert.equal(problem({ name: "" }), "Название: заполните поле");
    assert.equal(problem({ name: "" }, { name: "Имя" }), "Имя: заполните поле");
    assert.equal(problem({ image: "ftp://a" }), "Изображение: некорректный URL изображения");
    assert.equal(problem({ name: valid.description }), "Название и описание совпадают");
    assert.equal(
      problem({ description: "", rating: 6 }), "Описание: не короче 10 символов. Рейтинг из 5: не больше 5",
      "several problems are listed together",
    );
  });

  await test("a link needs an address; a button of a block does not", () => {
    for (const empty of ["", "  ", null, undefined]) {
      assert.equal(typeof validateRequiredCmsActionHref(empty), "string");
      assert.equal(validateCmsActionHref(empty), true);
    }
    assert.equal(validateRequiredCmsActionHref("/events"), true);
    assert.equal(typeof validateRequiredCmsActionHref("//example.com"), "string");
  });

  await test("the sign-in returns to the screen that asked for it", () => {
    const search = (returnTo: string) => new URL(adminLoginPath(returnTo), "https://site.test").search;
    assert.equal(adminLoginTarget(search("/admin/data?resource=trips")), "/admin/data?resource=trips");
    assert.equal(adminLoginTarget(search("/admin/collections/pages/4")), "/admin/collections/pages/4");
    for (const other of ["", "/trips", "/administrator", "https://example.com/admin", "//example.com/admin", "/\\example.com/admin", "/admin/login", "/admin/logout", "/admin/../trips"]) {
      assert.equal(adminLoginTarget(search(other)), "/admin", other);
    }
    assert.equal(adminLoginTarget(""), "/admin");
  });

  await test("a JSON field keeps broken text on screen and refuses to save it", () => {
    const versions = { en: { title: "Mir Castle" } };
    assert.deepEqual(parseJsonFieldText(formatJsonFieldText(versions)), versions);
    assert.equal(validateJsonObjectField(versions), true);

    const broken = '{ "en": { "title": "Mir Castle" ';
    assert.equal(formatJsonFieldText(parseJsonFieldText(broken)), broken);
    assert.equal(typeof validateJsonObjectField(parseJsonFieldText(broken)), "string");
    assert.equal(typeof validateJsonObjectField(parseJsonFieldText("[1, 2]")), "string");

    assert.equal(parseJsonFieldText("  "), null, "an emptied field clears the value");
    assert.equal(validateJsonObjectField(null), true);
  });

  await test("an imported place is saved with its own values; new values follow the form", () => {
    const stored = {
      category: "church",
      city: "д. ".padEnd(183, "о"),
      region: "Минская область",
      theme_tags: ["calendar-event", "event"],
      protected_area_tags: ["protected-area"],
    };
    const card = {
      category: stored.category,
      city: stored.city,
      region: stored.region,
      themeTags: [...stored.theme_tags],
      protectedAreaTags: [...stored.protected_area_tags],
    };
    assert.equal(catalogChangeProblem(card, stored), null, "an unchanged card");
    assert.equal(catalogChangeProblem({ ...card, category: "culture", themeTags: ["event", "sightseeing"] }, stored), null);
    assert.match(catalogChangeProblem({ ...card, category: "hotel" }, stored)!, /hotel/);
    assert.match(catalogChangeProblem({ ...card, themeTags: ["nature"] }, stored)!, /nature/);
    assert.match(catalogChangeProblem({ ...card, protectedAreaTags: ["UNESCO-MAB"] }, stored)!, /UNESCO-MAB/);
    assert.match(catalogChangeProblem({ ...card, city: `${stored.city}!` }, stored)!, /160/);
    assert.equal(catalogChangeProblem({ city: null, themeTags: [] }, { ...stored, city: null, theme_tags: null }), null);
  });

  await test("the trip form sends on only what the administrator has changed", () => {
    const stored = {
      id: "trip", name: "Weekend", start_date: null, end_date: null,
      total_budget: "500.00", currency: "BYN", workspace_mode: "group",
    };
    const form = { name: "Weekend", startDate: null, endDate: null, totalBudget: 500, currency: "BYN", workspaceMode: "group" };
    assert.deepEqual(changedTripFields(form, stored), {});
    assert.deepEqual(changedTripFields({ ...form, currency: "USD" }, stored), { currency: "USD" });
    assert.deepEqual(
      changedTripFields({ ...form, startDate: "2027-05-10", endDate: "2027-05-12" }, stored),
      { startDate: "2027-05-10", endDate: "2027-05-12" },
    );
    assert.deepEqual(changedTripFields({ startDate: null }, { ...stored, start_date: "2027-05-10" }), { startDate: null });
    assert.match(tripRefusalText("WORKSPACE_MODE_GROUP_REQUIRED"), /участник/);
    assert.equal(tripRefusalText(undefined), "Не удалось изменить поездку");
  });

  await test("the audit log names roles, actions and sections in words", () => {
    assert.equal(adminRoleLabel("content-manager"), "Менеджер контента");
    assert.equal(adminRoleLabel("moderator"), "Модератор");
    assert.equal(auditActionLabel("blog.delete"), "Удалил статью блога");
    assert.equal(auditActionLabel("page-block.create"), "Создал блок страницы");
    assert.equal(auditActionLabel("partner-request.status"), "Изменил статус партнёрской заявки");
    assert.equal(auditActionLabel("catalog.photo-candidate.approve"), "Одобрил найденную фотографию места");
    assert.equal(auditActionLabel("something.new"), "Действие: something.new", "an unknown code stays readable");
    assert.equal(auditSectionLabel("blog_posts"), "статьи блога");
  });

  await test("an export line keeps dates plain and formulas harmless", () => {
    assert.equal(
      csvLine([new Date("2026-12-25T20:04:08.237Z"), null, { a: 1 }, 'say "hi"', "=1+1", 5]),
      '"2026-12-25T20:04:08.237Z","","{""a"":1}","say ""hi""","\'=1+1","5"',
    );
  });

  await test("a visitor receives the content of a page without its editorial fields", () => {
    const editorial = { updatedBy: "editor@example.test", updated_by: "editor@example.test", createdAt: "2026-01-01" };
    const page = publicCmsPage(
      { id: 1, slug: "terms", title: "Условия", metaTitle: "Условия BELTRIP", ...editorial },
      [{ id: 2, page_slug: "terms", kind: "faq", title: "Вопрос", ...editorial }],
    );
    assert.deepEqual(page, {
      id: 1, slug: "terms", title: "Условия", metaTitle: "Условия BELTRIP",
      blocks: [{ id: 2, page_slug: "terms", kind: "faq", title: "Вопрос" }],
    });
  });

  await test("a link to a record becomes an address, the record itself is not sent", () => {
    const bundled = allEvents[0]!;
    const secret = { submitted_by_email: "author@example.test", updated_by: "editor@example.test" };
    const link = (relationTo: string, value: unknown, more: object = {}) => ({
      type: "link", children: [{ type: "text", text: "ссылка" }], fields: { linkType: "internal", newTab: true, doc: { relationTo, value }, ...more },
    });
    const body = { root: { type: "root", children: [{ type: "paragraph", children: [
      link("pages", { id: 1, slug: "terms", status: "published", ...secret }),
      link("pages", { id: 2, slug: "new-page", status: "draft", ...secret }),
      link("blog-posts", { id: 3, slug: "свята-ў-мінску", status: "approved", ...secret }),
      link("events", { id: 4, slug: "", title: "Фестиваль сыра", status: "published", verification_status: "verified", event_date: "2027-06-05", ...secret }),
      link("events", { id: 8, slug: "imported-row", title: bundled.title, status: "archived", verification_status: "historical", source_row: bundled.sourceRow, source_year: bundled.sourceYear, ...secret }),
      link("events", { id: 9, slug: "unchecked", title: "Событие без проверки", status: "archived", verification_status: "needs-review", ...secret }),
      link("admin-users", { id: 5, email: "admin@example.test" }),
      link("pages", 6),
      link("pages", { id: 7, slug: "terms", status: "published", ...secret }, { linkType: "custom", url: "https://example.test/" }),
      { type: "relationship", relationTo: "admin-users", value: { id: 5, email: "admin@example.test" } },
    ] }] } };
    const page = publicCmsPage({ id: 1, slug: "help", title: "Помощь", body }, [{ id: 2, kind: "section", body }]);
    assert.ok(!JSON.stringify(page).includes("@example.test"));
    for (const { root } of [page.body!, page.blocks![0]!.body!]) {
      assert.deepEqual(root!.children![0]!.children!.map((node) => node.fields?.url), [
        "/terms", undefined, `/article/${encodeURIComponent("свята-ў-мінску")}`, "/event/4", `/event/${bundled.id}`, undefined, undefined, undefined, "https://example.test/",
      ]);
      assert.equal(root!.children![0]!.children![0]!.children![0]!.text, "ссылка");
    }
  });

  console.log(`admin panel tests: ${passed} passed`);
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error);
  process.exit(1);
});
