/**
 * The guest planner reads the catalog in the visitor's language and turns a
 * confirmed plan into a trip that keeps everything the visitor entered.
 * Needs DATABASE_URL of a migrated, disposable database.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { guestPlannerInputSchema, type GuestPlannerInput } from "../src/guestPlanner/contracts.js";
import { importGuestPlannerTrip, listGuestPlannerCatalog, loadGuestPlannerPlaces } from "../src/guestPlanner/service.js";
import { pool, query, queryOne } from "../src/db.js";

const tag = randomUUID().slice(0, 8);
const place = (name: string) => `guest-${tag}-${name}`;
const owner = randomUUID();
const trips: string[] = [];

const catalog = (page: number, limit: number, locale: GuestPlannerInput["locale"] = "ru") =>
  listGuestPlannerCatalog({ destination: "belarus", categories: [], q: tag, city: "", freeOnly: false, page, limit, locale });

function plan(patch: Partial<GuestPlannerInput> = {}): GuestPlannerInput {
  return guestPlannerInputSchema.parse({
    draftId: randomUUID(),
    departure: { label: "Вильнюс, Литва", country: "Литва", city: "Вильнюс", lat: 54.6872, lng: 25.2797 },
    destination: "belarus",
    startDate: "2027-05-10",
    endDate: "2027-05-12",
    travelers: 3,
    budget: 3000,
    interests: ["culture"],
    poiIds: [place("culture-0"), place("culture-1")],
    locale: "ru",
    ...patch,
  });
}

async function importPlan(patch: Partial<GuestPlannerInput> = {}): Promise<string> {
  const input = plan(patch);
  trips.push(input.draftId);
  const result = await importGuestPlannerTrip(owner, input, await loadGuestPlannerPlaces(input));
  assert.deepEqual(result, { tripId: input.draftId, created: true });
  return input.draftId;
}

const destination = async (tripId: string) =>
  (await queryOne<{ value: string }>("SELECT route_json->>'destination' AS value FROM trips WHERE id = $1", [tripId]))!.value;

let passed = 0;
async function check(name: string, body: () => Promise<void>) {
  await body();
  passed += 1;
  console.log(`PASS ${name}`);
}

try {
  await query(
    `INSERT INTO users (id, email, password_hash, name, is_verified, qa_paid_override)
     VALUES ($1, $2, 'not-a-login-hash', 'Guest planner', true, true)`,
    [owner, `${owner}@example.test`]
  );
  for (const category of ["culture", "nature", "food"]) {
    for (let index = 0; index < 4; index += 1) {
      const id = place(`${category}-${index}`);
      await query(
        `INSERT INTO location_catalog (id, name_key, name, name_ru, description_key, description, description_ru, description_en, category,
                                       rating, price, duration, image, lat, lng, city, region, content_status, is_active)
         VALUES ($1, 'k', $1, $1, 'k', 'Описание', $2, $3, $4, 0, '', '', '', $5, 27.5, 'Минск', 'Минская область', 'published', true)`,
        [id, index === 0 ? null : "Русское описание", index === 1 ? "English description" : null, category, 53.5 + index / 10]
      );
      await query(
        `INSERT INTO location_catalog_photos (catalog_id, webp, width, height, byte_size, content_hash, attribution, license_code,
                                              source_page_url, verified_at, is_approved)
         VALUES ($1, '\\x00', 1, 1, 1, $1, 'QA', 'cc0', 'https://example.org/photo', now(), true)`,
        [id]
      );
    }
  }

  await check("descriptions come in the language of the page with the fallback of the catalog", async () => {
    const described = async (locale: GuestPlannerInput["locale"]) => {
      const { items } = await catalog(1, 24, locale);
      return [0, 1, 2].map((index) => items.find((item) => item.id === place(`culture-${index}`))!.description);
    };
    assert.deepEqual(await described("en"), ["Описание", "English description", "Русское описание"]);
    assert.deepEqual(await described("ru"), ["Описание", "Русское описание", "Русское описание"]);
    const [chosen] = await loadGuestPlannerPlaces(plan({ poiIds: [place("culture-1")], locale: "en" }));
    assert.equal(chosen!.description, "English description");
  });

  await check("a photo under CC BY comes with its author, other photos without a line", async () => {
    await query("UPDATE location_catalog_photos SET attribution = 'Author', license_code = 'cc-by-sa-4.0' WHERE catalog_id = $1", [place("culture-1")]);
    const { items } = await catalog(1, 24);
    const credit = (name: string) => items.find((item) => item.id === place(name))!.photoCredit;
    assert.deepEqual(credit("culture-1"), { attribution: "Author", license: "cc-by-sa-4.0", sourceUrl: "https://example.org/photo" });
    assert.equal(credit("culture-0"), null);
  });

  await check("every page mixes the categories and all pages together hold every place once", async () => {
    const pages = await Promise.all([1, 2, 3, 4].map((page) => catalog(page, 3)));
    assert.deepEqual([pages[0]!.total, pages[0]!.totalPages], [12, 4]);
    for (const { items } of pages) {
      assert.deepEqual(items.map((item) => item.category).sort(), ["culture", "food", "nature"]);
    }
    assert.equal(new Set(pages.flatMap(({ items }) => items.map((item) => item.id))).size, 12);
  });

  await check("a search finds the places of a city or a region by its translated name", async () => {
    const found = async (terms: { matchedCities?: string[]; matchedRegions?: string[] }) => {
      const { items } = await listGuestPlannerCatalog({
        destination: "belarus", categories: [], q: "Lelchytsy", city: "", freeOnly: false, page: 1, limit: 24, locale: "en", ...terms,
      });
      return items.filter((item) => item.id.startsWith(`guest-${tag}-`)).map((item) => item.id);
    };
    await query("UPDATE location_catalog SET city = 'Лельчицы', region = 'Гомельская область' WHERE id = $1", [place("culture-3")]);
    assert.deepEqual(await found({}), []);
    assert.deepEqual(await found({ matchedCities: ["Лельчицы"] }), [place("culture-3")]);
    assert.deepEqual(await found({ matchedRegions: ["Гомельская область"] }), [place("culture-3")]);
  });

  await check("an imported trip states how many people it is planned for", async () => {
    const saved = async (patch: Partial<GuestPlannerInput>) =>
      queryOne<{ travelers: number; description: string; workspace_mode: string }>(
        "SELECT (creation_state_json->>'travelers')::int AS travelers, description, workspace_mode FROM trips WHERE id = $1",
        [await importPlan(patch)]
      );
    assert.deepEqual(await saved({ locale: "en" }), { travelers: 3, description: "Travelers: 3", workspace_mode: "group" });
    assert.deepEqual(await saved({ travelers: 1 }), { travelers: 1, description: "", workspace_mode: "solo" });
  });

  await check("an imported trip names its destination in the language of the visitor", async () => {
    assert.equal(await destination(await importPlan()), "Беларусь");
    assert.equal(await destination(await importPlan({ destination: "minsk-region", locale: "en" })), "Minsk Region");
  });

  await check("the name of an imported trip holds no Russian city in another language", async () => {
    const name = async (locale: GuestPlannerInput["locale"]) =>
      (await queryOne<{ name: string }>("SELECT name FROM trips WHERE id = $1", [await importPlan({ locale })]))!.name;
    assert.equal(await name("ru"), "Маршрут: Минск");
    assert.equal(await name("en"), `Route: ${place("culture-0")}`);
    assert.equal(await name("zh"), `路线: ${place("culture-0")}`);
  });

  await check("trips imported earlier get the name, other destinations stay", async () => {
    const [russian, english, renamed, own] = [
      await importPlan({ destination: "minsk-region" }),
      await importPlan({ destination: "minsk", locale: "en" }),
      await importPlan(),
      await importPlan(),
    ];
    await query("UPDATE users SET profile_json = '{\"language\":\"be\"}' WHERE id = $1", [owner]);
    const store = (tripId: string, value: string) =>
      query("UPDATE trips SET route_json = jsonb_set(route_json, '{destination}', to_jsonb($2::text)) WHERE id = $1", [tripId, value]);
    await store(russian, "minsk-region");
    await store(english, "minsk");
    await store(renamed, "belarus");
    await query("UPDATE trips SET name = 'Отпуск', route_json = route_json - 'source' WHERE id = $1", [renamed]);
    await store(own, "Мирский замок");
    const migration = readFileSync(new URL("../migrations/107_guest_import_destination.sql", import.meta.url), "utf8");
    for (let run = 0; run < 2; run += 1) {
      await pool.query(migration);
      assert.deepEqual(
        await Promise.all([russian, english, renamed, own].map(destination)),
        ["Мінская вобласць", "Minsk", "Беларусь", "Мирский замок"]
      );
    }
  });

  console.log(`${passed} passed`);
} finally {
  await pool.query("DELETE FROM trips WHERE id = ANY($1::text[])", [trips]);
  await pool.query("DELETE FROM users WHERE id = $1", [owner]);
  await pool.query("DELETE FROM location_catalog WHERE id LIKE $1", [`guest-${tag}-%`]);
  await pool.end();
}
