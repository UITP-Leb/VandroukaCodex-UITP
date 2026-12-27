import { test, expect } from "./support.mjs";
import AxeBuilder from "@axe-core/playwright";

function waitForCatalogResponse(page, expected) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/locations/catalog")
      && Object.entries(expected).every(([key, value]) => url.searchParams.get(key) === value)
      && response.ok();
  });
}

test("public catalog finds a place and hides it when its photo is broken", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "catalog behavior is covered once in Chromium");
  await page.goto("/ru/catalog", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1, name: "Достопримечательности Беларуси" })).toBeVisible();
  await expect(page.locator("article").first()).toBeVisible();
  const searchResponse = waitForCatalogResponse(page, { q: "Мирский замок" });
  await page.getByPlaceholder("Поиск по названию, городу, области...").fill("Мирский замок");
  await searchResponse;

  const card = page.getByTestId("catalog-card-qa-poi-mir-culture");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("catalog-photo-qa-poi-mir-culture")).toHaveAttribute("alt", "Мирский замок");

  await page.route("**/locations/catalog/qa-poi-mir-culture/photo.webp*", (route) => route.abort());
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("article").first()).toBeVisible();
  const reloadSearchResponse = waitForCatalogResponse(page, { q: "Мирский замок" });
  await page.getByPlaceholder("Поиск по названию, городу, области...").fill("Мирский замок");
  await reloadSearchResponse;
  await expect(page.getByTestId("catalog-card-qa-poi-mir-culture")).toHaveCount(0);
});

test("the catalog opens with one request and names the author of a photo", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "catalog behavior is covered once in Chromium");
  const firstPages = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/locations/catalog") && url.searchParams.get("page") === "1") firstPages.push(url.search);
  });
  await page.goto("/ru/catalog", { waitUntil: "domcontentloaded" });
  const card = page.getByTestId("catalog-card-qa-poi-mir-culture");
  await expect(card).toBeVisible();
  await expect(card.getByRole("link", { name: "Источник фото: QA Photographer, лицензия cc-by-4.0" }))
    .toHaveAttribute("href", "https://example.test/mir-source");
  // A repeated request would start right after the page is ready.
  await page.waitForTimeout(1_000);
  expect(firstPages).toHaveLength(1);
});

test("a wrong price range is explained and keeps the list", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "catalog behavior is covered once in Chromium");
  await page.goto("/ru/catalog", { waitUntil: "domcontentloaded" });
  const cards = page.locator("article");
  await expect(cards.first()).toBeVisible();
  const asked = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/locations/catalog")) asked.push([url.searchParams.get("minPrice"), url.searchParams.get("maxPrice")]);
  });
  const wrongRange = page.getByText("Максимальная цена должна быть не меньше минимальной.");
  await page.getByLabel("От, BYN").pressSequentially("10", { delay: 50 });
  await expect.poll(() => asked).toEqual([["10", null]]);
  await page.getByLabel("До, BYN").fill("5");
  await expect(wrongRange).toBeVisible();
  await expect(cards.first()).toBeVisible();
  await expect(page.getByText("Не удалось загрузить достопримечательности")).toHaveCount(0);
  expect(asked).toEqual([["10", null]]);

  await page.getByLabel("До, BYN").fill("500");
  await expect(wrongRange).toHaveCount(0);
  await expect.poll(() => asked).toEqual([["10", null], ["10", "500"]]);
});

test("a page of the catalog that did not load can be asked for again", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "catalog behavior is covered once in Chromium");
  const asked = [];
  await page.route((url) => url.pathname.endsWith("/locations/catalog"), async (route) => {
    const number = Number(new URL(route.request().url()).searchParams.get("page"));
    asked.push(number);
    if (number === 2 && asked.filter((value) => value === 2).length === 1) {
      return route.fulfill({ status: 503, json: { error: "unavailable" } });
    }
    return route.fulfill({
      json: {
        items: [{
          id: `qa-page-${number}`, name: `Место ${number}`, description: "", coordinates: [53 + number, 27], category: "culture", rating: null,
          image: "/api/locations/catalog/qa-poi-mir-culture/photo.webp", photo: { attribution: "QA", license: "proprietary-approved" },
        }],
        cities: [], total: 3, page: number, totalPages: 3,
      },
    });
  });
  await page.goto("/ru/catalog", { waitUntil: "domcontentloaded" });
  const alert = page.getByRole("alert").filter({ hasText: "Не удалось загрузить достопримечательности" });
  await expect(alert).toBeVisible();
  await expect(page.getByRole("heading", { name: "Место 1" })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(asked, "a failed page is not repeated by itself").toEqual([1, 2]);

  await alert.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByRole("heading", { name: "Место 3" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Место 2" })).toBeVisible();
  await expect(alert).toHaveCount(0);
  expect(asked).toEqual([1, 2, 2, 3]);
});

test("catalog filters explain unknown prices and remain accessible", async ({ page }, testInfo) => {
  await page.goto("/ru/catalog", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(/Места без подтверждённой цены показываются/)).toBeVisible();
  await expect(page.locator("article").first()).toBeVisible();
  const foodResponse = waitForCatalogResponse(page, { category: "food" });
  await page.getByRole("button", { name: "Еда" }).click();
  await foodResponse;
  await expect(page.getByRole("button", { name: "Еда" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("article").first()).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "catalog horizontal overflow").toBeLessThanOrEqual(2);

  if (testInfo.project.name.startsWith("chromium")) {
    const accessibility = await new AxeBuilder({ page }).exclude("[data-nextjs-toast]").analyze();
    expect(accessibility.violations.filter((item) => ["critical", "serious"].includes(item.impact))).toEqual([]);
  }
});
