import { test, expect } from "./support.mjs";

/** The places of a trip: choosing one, turning the pages, filters and photos. */
const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");

test.beforeEach(async ({}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1440", "covered once in Chromium");
  test.setTimeout(90_000);
});

let organizer;
let tripId;

async function api(method, path, data) {
  const response = await fetch(`${apiBase}/api${path}`, {
    method,
    headers: { "content-type": "application/json", ...(organizer && { authorization: `Bearer ${organizer.accessToken}` }) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

const isCatalog = (url) => new URL(url).pathname.endsWith("/locations/catalog");
const card = (page, name) => page.locator("article").filter({ has: page.getByRole("heading", { name, exact: true }) });
const nothingFound = (page) => page.getByText("Ничего не найдено");

async function openLocations(page) {
  await page.context().addInitScript(() => localStorage.setItem("vandrouka.cookie-consent", "accepted"));
  const response = await page.context().request.post("/api/auth/session", {
    data: { action: "login", email: process.env.QA_ORGANIZER_EMAIL, password: process.env.QA_ORGANIZER_PASSWORD },
  });
  expect(response.status()).toBe(200);
  await page.goto(`/ru/dashboard/trip/${tripId}/locations`, { waitUntil: "domcontentloaded" });
}

/** Two pages of one place each. `hold` keeps the answer to a request back until the returned function is called. */
async function serveTwoPages(page, hold) {
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  const asked = [];
  await page.route((url) => isCatalog(url.href), async (route) => {
    const params = new URL(route.request().url()).searchParams;
    asked.push(`${params.get("page")}${params.get("category") ? ` ${params.get("category")}` : ""}`);
    if (hold(params)) await released;
    const number = Number(params.get("page"));
    await route.fulfill({
      json: {
        items: [{
          id: `qa-page-${number}`, name: `Место ${number}`, description: "", coordinates: [53 + number, 27], category: "culture", rating: null,
          image: "/api/locations/catalog/qa-poi-mir-culture/photo.webp", hasStoredPhoto: true,
        }],
        cities: [], total: 40, page: number, limit: 24, totalPages: 2,
      },
    }).catch(() => undefined);
  });
  return { asked, release };
}

test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.name !== "chromium-1440") return;
  organizer = await api("POST", "/auth/login", {
    email: process.env.QA_ORGANIZER_EMAIL,
    password: process.env.QA_ORGANIZER_PASSWORD,
  });
  ({ id: tripId } = await api("POST", "/trips", { name: "QA places" }));
  await api("PATCH", `/trips/${tripId}/creation`, { onboardingCompleted: true, tripType: "friends" });
  await api("PATCH", `/trips/${tripId}`, { startDate: "2027-06-10", endDate: "2027-06-14" });
});

test.afterAll(async () => {
  if (tripId) await api("DELETE", `/trips/${tripId}`).catch(() => undefined);
});

test("the button of a card works from the keyboard and the card opens by its own key", async ({ page }) => {
  await openLocations(page);
  const place = card(page, "Мирский замок");
  await place.getByRole("button", { name: "Выбрать для себя" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("«Мирский замок» добавлено в ваш выбор")).toBeVisible();
  await expect(place.getByRole("button", { name: "Убрать мой выбор" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await place.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("Мирский замок");
});

test("a slow catalog is not reported as an empty one", async ({ page }) => {
  const { asked, release } = await serveTwoPages(page, () => true);
  await openLocations(page);
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  await page.waitForTimeout(1_000);
  await expect(nothingFound(page)).toHaveCount(0);
  release();
  await expect(card(page, "Место 1")).toBeVisible();
  await expect(nothingFound(page)).toHaveCount(0);
});

test("the search field stays while a failed catalog is asked for again", async ({ page }) => {
  let failing = true;
  await page.route((url) => isCatalog(url.href), async (route) => {
    if (failing) return route.fulfill({ status: 503, json: { error: "unavailable" } });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    return route.fallback();
  });
  await openLocations(page);
  await expect(page.getByText("Не удалось загрузить каталог локаций.")).toBeVisible({ timeout: 20_000 });
  // The page repeats a failed first request by itself once more.
  await page.waitForTimeout(2_500);
  failing = false;
  const search = page.getByPlaceholder("Поиск локаций...");
  await search.pressSequentially("Мирский", { delay: 80 });
  await expect(page.getByText("Не удалось загрузить каталог локаций.")).toHaveCount(0);
  await expect(nothingFound(page)).toHaveCount(0);
  await expect(search).toBeFocused();
  await search.pressSequentially(" замок", { delay: 80 });
  await expect(card(page, "Мирский замок")).toBeVisible();
  await expect(search).toHaveValue("Мирский замок");
});

test("the old cards are dimmed while another page loads and a filter opens its first page", async ({ page }) => {
  const { asked, release } = await serveTwoPages(page, (params) => params.get("page") === "2");
  await openLocations(page);
  const first = card(page, "Место 1");
  await expect(first).toBeVisible();
  const opacity = () => first.evaluate((node) => Number(getComputedStyle(node.parentElement).opacity));
  await expect.poll(opacity).toBe(1);

  const next = page.getByRole("button", { name: "Далее", exact: true });
  await next.click();
  await expect(next).toBeDisabled();
  await expect(first).toBeVisible();
  await expect.poll(opacity).toBeLessThan(1);
  release();
  await expect(card(page, "Место 2")).toBeVisible();

  asked.length = 0;
  await page.getByRole("tab", { name: "Природа" }).click();
  await expect(card(page, "Место 1")).toBeVisible();
  expect(asked).toEqual(["1 nature"]);
});

test("a typed price is asked for once", async ({ page }) => {
  await openLocations(page);
  await expect(card(page, "Мирский замок")).toBeVisible();
  const asked = [];
  page.on("request", (request) => { if (isCatalog(request.url())) asked.push(new URL(request.url()).searchParams.get("maxPrice")); });
  await page.getByLabel("До, BYN").pressSequentially("1500", { delay: 60 });
  await expect.poll(() => asked).toEqual(["1500"]);
  await page.waitForTimeout(600);
  expect(asked).toEqual(["1500"]);
});

test("a place stays in the list when its photo does not load", async ({ page }) => {
  await page.route("**/locations/catalog/qa-poi-mir-culture/photo.webp*", (route) => route.abort());
  const failed = page.waitForEvent("requestfailed", (request) => request.url().includes("qa-poi-mir-culture/photo.webp"));
  await openLocations(page);
  await failed;
  await expect(card(page, "Мирский замок")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(card(page, "Мирский замок").getByRole("button", { name: /Выбрать для себя|Убрать мой выбор/ })).toBeVisible();
});
