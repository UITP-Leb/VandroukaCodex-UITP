import { test, expect, tooWide } from "./support.mjs";
import AxeBuilder from "@axe-core/playwright";

function qaClientIp(testInfo) {
  const key = `${testInfo.project.name}:${testInfo.title}`;
  const octet = key.split("").reduce((sum, char) => (sum + char.charCodeAt(0)) % 220, 0) + 20;
  return `203.0.113.${octet}`;
}

test.beforeEach(async ({ context }, testInfo) => {
  await context.setExtraHTTPHeaders({ "x-forwarded-for": qaClientIp(testInfo) });
});

function isoDay(offset) {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

async function openPlaces(page, { budget = 1000, departure = "Москва" } = {}) {
  await page.goto("/ru/planner", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("guest-planner")).toBeVisible();
  await page.getByTestId("guest-departure").fill(departure);
  await page.getByTestId("guest-start-date").fill(isoDay(10));
  await page.getByTestId("guest-end-date").fill(isoDay(13));
  await page.getByTestId("guest-travelers").fill("2");
  await page.getByTestId("guest-budget").fill(String(budget));
  await page.getByTestId("guest-continue").click();
  await expect(page.locator('[data-testid^="guest-place-"]').first()).toBeVisible();
}

async function buildPreview(page, count = 1) {
  const places = page.locator('[data-testid^="guest-place-"]');
  await expect.poll(() => places.count()).toBeGreaterThanOrEqual(6);
  for (let index = 0; index < count; index += 1) await places.nth(index).click();
  await page.getByTestId("guest-build").click();
  await expect(page.getByTestId("guest-preview")).toBeVisible();
}

test("guest planner builds an honest one-place route across browser matrix", async ({ page }, testInfo) => {
  await openPlaces(page);
  await buildPreview(page);
  await expect(page.getByTestId("guest-route-degraded")).toHaveCount(0);
  await expect(page.getByTestId("guest-preview")).toContainText(/\d км/);
  await expect(page.getByTestId("guest-preview").locator("ol li")).toHaveCount(2);

  expect(await tooWide(page), "guest planner horizontal overflow").toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("guest-planner-one-poi.png"), fullPage: true });
});

test("guest planner enforces five-place maximum and rejects the sixth in UI", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await openPlaces(page);
  const places = page.locator('[data-testid^="guest-place-"]');
  for (let index = 0; index < 5; index += 1) await places.nth(index).click();
  await places.nth(5).click();
  await expect(page.getByText("Лимит бесплатного маршрута — 5 точек. Удалите одну точку, чтобы добавить другую.", { exact: true })).toBeVisible();
  await expect(page.locator('[data-testid^="guest-place-"][aria-pressed="true"]')).toHaveCount(5);
  await page.getByTestId("guest-build").click();
  await expect(page.getByTestId("guest-preview").locator("ol li")).toHaveCount(6);
});

test("guest planner zero budget stays free and suggests walking", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await openPlaces(page, { budget: 0 });
  const places = page.locator('[data-testid^="guest-place-"]');
  await expect.poll(() => places.count()).toBeGreaterThan(0);
  // The price is written under the card, next to the button that selects it.
  for (const card of await places.all()) await expect(card.locator("..")).toContainText("Бесплатно");
  await places.first().click();
  await page.getByTestId("guest-build").click();
  await expect(page.getByTestId("guest-preview")).toContainText(/пеш|прогул/i);
});

test("guest planner shows provider degradation without invented route metrics", async ({ page, context }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await context.setExtraHTTPHeaders({ "x-forwarded-for": qaClientIp(testInfo), "x-qa-routing-mode": "timeout" });
  await openPlaces(page);
  await buildPreview(page);
  await expect(page.getByTestId("guest-route-degraded")).toBeVisible();
  await expect(page.getByTestId("guest-preview")).not.toContainText(/\d км/);
});

test("guest planner may be left while the map of the route is still opening", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openPlaces(page);
  await buildPreview(page, 2);
  for (let visit = 0; visit < 4; visit += 1) {
    await page.goBack();
    await expect(page.getByTestId("guest-build")).toBeVisible();
    await page.goForward();
    await page.locator(".leaflet-container").waitFor();
  }
  await page.goBack();
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});

test("guest planner restores draft, supports history, and redirects save safely", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await openPlaces(page);
  await buildPreview(page);

  await page.goBack();
  await expect(page.locator('[data-testid^="guest-place-"]').first()).toBeVisible();
  await page.goForward();
  await expect(page.getByTestId("guest-preview")).toBeVisible();

  // A route built for another choice of places is not offered again.
  await page.goBack();
  await page.locator('[data-testid^="guest-place-"]').nth(1).click();
  await page.goForward();
  await expect(page).toHaveURL(/#places$/);
  await expect(page.getByTestId("guest-build")).toBeVisible();
  await page.getByTestId("guest-build").click();
  await expect(page.getByTestId("guest-preview").locator("ol li")).toHaveCount(3);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-testid^="guest-place-"]').first()).toBeVisible();
  await page.getByTestId("guest-build").click();
  await expect(page.getByTestId("guest-preview")).toBeVisible();
  await page.getByTestId("guest-save").click();
  await expect(page).toHaveURL(/\/ru\/auth\?redirect=%2Fru%2Fplanner%2Fimport$/);
});

test("guest planner does not open a route for a choice that changed while it was built", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await openPlaces(page);
  let release;
  await page.route("**/guest-planner/preview", async (route) => {
    await new Promise((resolve) => { release = resolve; });
    await route.continue();
  });
  const build = async (whileBuilding) => {
    release = undefined;
    await page.getByTestId("guest-build").click();
    await expect.poll(() => typeof release).toBe("function");
    await whileBuilding();
    const answer = page.waitForResponse("**/guest-planner/preview");
    release();
    await answer;
  };
  const places = page.locator('[data-testid^="guest-place-"]');
  await places.nth(0).click();
  await places.nth(1).click();
  await build(() => places.nth(0).click());
  await expect(page.getByTestId("guest-build")).toBeEnabled();
  await expect(page).toHaveURL(/#places$/);

  // A visitor who went back to the details stays there.
  await build(() => page.goBack());
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/#details$/);
  await page.getByTestId("guest-continue").click();

  await build(async () => {});
  await expect(page.getByTestId("guest-preview").locator("ol li")).toHaveCount(2);
});

test("guest planner never shows an empty step after leaving the page and going back", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await openPlaces(page);
  await buildPreview(page);
  await page.getByTestId("guest-transport-next").click();
  await page.getByTestId("guest-transport-pricing").click();
  await expect(page).toHaveURL(/\/ru\/tariffs$/);
  for (let visit = 0; visit < 2; visit += 1) {
    await page.goBack();
    await expect(page).toHaveURL(/#places$/);
    await expect(page.getByTestId("guest-build")).toBeVisible();
    await expect(page.getByText("Выбрано: 1 из 5", { exact: true })).toBeVisible();
  }
  await page.getByTestId("guest-build").click();
  await expect(page.getByTestId("guest-preview")).toBeVisible();
});

test("guest planner finds a city by its name in the language of the page", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await openPlaces(page);
  await page.goto("/en/planner", { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-testid^="guest-place-"]').nth(5)).toBeVisible();
  await page.getByRole("searchbox").fill("brest");
  await expect(page.getByTestId("guest-place-qa-poi-mir-culture")).toHaveCount(0);
  await expect(page.getByTestId("guest-place-qa-poi-brest-entertainment")).toBeVisible();
});

test("guest planner keeps the chosen places while the search and the budget change", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await openPlaces(page);
  const chosen = page.getByText(/^\d\. /);
  await page.getByTestId("guest-place-qa-poi-mir-culture").click();
  await page.getByTestId("guest-place-qa-poi-brest-entertainment").click();
  await page.getByRole("searchbox").fill("grodno");
  await expect(page.getByTestId("guest-place-qa-poi-mir-culture")).toHaveCount(0);
  await expect(chosen).toHaveText(["1. Мирский замок", "2. Брестская крепость"]);

  // A cleared and corrected budget is not a zero budget.
  await page.goBack();
  await page.getByTestId("guest-budget").fill("");
  await page.getByTestId("guest-continue").click();
  await expect(page.locator("#guest-budget-error")).toBeVisible();
  await page.getByTestId("guest-budget").pressSequentially("1200");
  await page.getByTestId("guest-continue").click();
  await expect(chosen).toHaveCount(2);

  await page.goBack();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("guest-budget")).toHaveValue("1200");
  await page.getByTestId("guest-budget").fill("0");
  await page.getByTestId("guest-continue").click();
  await expect(page.getByText("Места без подтверждённого бесплатного входа убраны: бюджет поездки 0 BYN.", { exact: true })).toBeVisible();
  await expect(chosen).toHaveText(["1. Мирский замок"]);
});

test("guest planner shows the answer to the last search and the rest of the catalog", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  const place = (id, name) => ({
    id, name, names: { ru: name, en: name, be: name, zh: name }, description: "", category: "culture", rating: null, duration: null,
    coordinates: [53.9, 27.56], city: "Минск", region: null, entryFee: null, priceDetails: null, isFree: false, image: null,
  });
  await page.route(/\/guest-planner\/catalog\?/, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const query = params.get("q");
    if (query === "slow") await new Promise((resolve) => setTimeout(resolve, 2_000));
    const number = Number(params.get("page"));
    const items = query ? [place(query, query)] : Array.from({ length: number === 1 ? 24 : 6 }, (_, index) => place(`p${number}-${index}`, `Место ${number}-${index}`));
    await route.fulfill({ json: { items, cities: [], total: query ? 1 : 30, page: number, limit: 24, totalPages: query ? 1 : 2 } }).catch(() => {});
  });
  await openPlaces(page);
  const places = page.locator('[data-testid^="guest-place-"]');
  await expect(places).toHaveCount(24);
  await page.getByRole("button", { name: "Показать ещё (6)", exact: true }).click();
  await expect(places).toHaveCount(30);
  await expect(page.getByTestId("guest-more-places")).toHaveCount(0);

  const slowSearch = page.waitForRequest(/q=slow/);
  await page.getByRole("searchbox").fill("slow");
  const slowAnswer = (await slowSearch).response();
  await page.getByRole("searchbox").fill("fast");
  await expect(page.getByTestId("guest-place-fast")).toBeVisible();
  await slowAnswer;
  await page.waitForTimeout(300);
  await expect(page.getByTestId("guest-place-fast")).toBeVisible();
  await expect(page.getByTestId("guest-place-slow")).toHaveCount(0);
});

test("guest planner headings are readable in the dark theme and use the site font", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/ru/planner", { waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const heading = page.getByRole("heading", { level: 2, name: "Контекст поездки" });
  await expect(heading).toHaveCSS("color", "rgb(21, 45, 67)");
  await expect(heading).toHaveCSS("font-family", /Plus Jakarta Sans.*Manrope/);
  await expect(page.getByTestId("guest-start-date")).toHaveCSS("color-scheme", "light");
});

test("guest planner takes a signed-in visitor straight to the import", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await page.goto("/ru/auth?redirect=%2Fru%2Fplanner", { waitUntil: "domcontentloaded" });
  await page.getByLabel("Электронная почта").fill(process.env.QA_ORGANIZER_EMAIL);
  await page.getByLabel("Пароль").fill(process.env.QA_ORGANIZER_PASSWORD);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/ru\/planner(?:#|$)/);
  await openPlaces(page);
  await buildPreview(page);
  await page.getByTestId("guest-save").click();
  await expect(page).toHaveURL(/\/ru\/planner\/import$/);
  await expect(page.getByRole("button", { name: "Подтвердить импорт", exact: true })).toBeVisible();
  await expect(page.locator("dl dd").first()).toHaveText(/^\d{1,2} [а-я]+ \d{4} г\. — \d{1,2} [а-я]+ \d{4} г\.$/);

  // The session outlives what the page remembers about it, so the sign-in page lets such a visitor through.
  await page.evaluate(() => localStorage.removeItem("auth-storage"));
  await page.goto("/ru/auth?redirect=%2Fru%2Fplanner%2Fimport", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/ru\/planner\/import$/);
  await expect(page.getByRole("button", { name: "Подтвердить импорт", exact: true })).toBeVisible();

  // A letter about a new address may belong to another account: its sign-in form stays.
  const letter = "/ru/auth?redirect=%2Fru%2Fverify-email%3Ftoken%3Dqa";
  await page.goto(letter, { waitUntil: "domcontentloaded" });
  await expect(page.getByLabel("Пароль", { exact: true })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(page.url()).toContain(letter);
});

test("guest planner direct locale routes render translated UI", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  const headings = {
    ru: "Соберите Беларусь по своим точкам",
    en: "Shape your own Belarus journey",
    be: "Збярыце Беларусь па сваіх кропках",
    zh: "按你的方式探索白俄罗斯",
  };
  for (const [locale, heading] of Object.entries(headings)) {
    const response = await page.goto(`/${locale}/planner`, { waitUntil: "domcontentloaded" });
    expect(response?.status()).toBeLessThan(400);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator("h1")).toHaveText(heading);
  }
});

test("guest planner leaves authenticated onboarding available", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  expect(process.env.QA_ORGANIZER_EMAIL).toBeTruthy();
  expect(process.env.QA_ORGANIZER_PASSWORD).toBeTruthy();
  await page.goto("/ru/auth?redirect=%2Fru%2Fonboarding", { waitUntil: "domcontentloaded" });
  await page.getByLabel("Электронная почта").fill(process.env.QA_ORGANIZER_EMAIL);
  await page.getByLabel("Пароль").fill(process.env.QA_ORGANIZER_PASSWORD);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/ru\/(?:register|onboarding)(?:\?|$)/);
  await page.goto("/ru/onboarding", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/ru\/onboarding$/);
  await expect(page.getByRole("heading", { name: "С кем вы путешествуете?" })).toBeVisible();
});

test("guest planner has no serious accessibility violations", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await openPlaces(page);
  await buildPreview(page);
  const accessibility = await new AxeBuilder({ page }).analyze();
  const serious = accessibility.violations.filter((item) => ["critical", "serious"].includes(item.impact));
  expect(serious, "guest planner accessibility").toEqual([]);
});

test("guest planner remains usable at 320px", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  await page.setViewportSize({ width: 320, height: 800 });
  await openPlaces(page);
  await buildPreview(page);
  expect(await tooWide(page), "320px horizontal overflow").toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("guest-planner-320.png"), fullPage: true });
});
