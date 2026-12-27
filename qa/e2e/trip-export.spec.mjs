import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { test, expect } from "./support.mjs";

/** PDF and Excel files of a trip: what is in them, on a computer and on a phone. */
const { Workbook } = createRequire(new URL("../../client/package.json", import.meta.url))("exceljs");
const apiBase = `${(process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "")}/api`;
const phone = { width: 390, height: 844 };

test.describe.configure({ mode: "serial" });
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1440", "covered once in Chromium");
  test.setTimeout(120_000);
});

let organizer;
let member;
let tripId;

async function api(person, method, path, data) {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${person.token}` },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

async function signInByApi(email, password) {
  const response = await fetch(`${apiBase}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  return { email, password, token: (await response.json()).accessToken };
}

async function enter(page, path) {
  await page.context().addInitScript((activeTrip) => {
    try {
      localStorage.setItem("vandrouka.cookie-consent", "accepted");
      localStorage.setItem("vandrouka-trips", JSON.stringify({ state: { trips: [], activeTrip }, version: 3 }));
    } catch {
      // The frame with the PDF has no storage.
    }
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  }, tripId);
  const { email, password } = organizer;
  const response = await page.context().request.post("/api/auth/session", { data: { action: "login", email, password } });
  expect(response.status()).toBe(200);
  await page.goto(path, { waitUntil: "domcontentloaded" });
}

async function save(page, buttonName) {
  const download = page.waitForEvent("download", { timeout: 30_000 });
  await page.getByRole("button", { name: buttonName, exact: true }).first().click();
  return readFile(await (await download).path());
}

async function sheetsOf(file) {
  const workbook = new Workbook();
  await workbook.xlsx.load(file);
  return Object.fromEntries(workbook.worksheets.map((sheet) => {
    const rows = [];
    sheet.eachRow((row) => rows.push(row.values.slice(1)));
    const pictures = sheet.getImages().map(({ imageId, range }) => ({ ...range.ext, bytes: workbook.getImage(imageId).buffer.length }));
    return [sheet.name, { rows, pictures }];
  }));
}

const hasPicture = (pdf) => pdf.includes("/Subtype /Image");
const ready = (page) => expect(page.getByRole("button", { name: "PDF", exact: true })).toBeEnabled({ timeout: 40_000 });

test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.name !== "chromium-1440") return;
  organizer = await signInByApi(process.env.QA_ORGANIZER_EMAIL, process.env.QA_ORGANIZER_PASSWORD);
  member = await signInByApi(process.env.QA_MEMBER_EMAIL, process.env.QA_MEMBER_PASSWORD);
  ({ id: tripId } = await api(organizer, "POST", "/trips", { name: "Export check" }));
  await api(organizer, "PATCH", `/trips/${tripId}/creation`, { onboardingCompleted: true, tripType: "friends" });
  await api(organizer, "PATCH", `/trips/${tripId}`, { startDate: "2027-03-01", endDate: "2027-03-03" });
  const { url } = await api(organizer, "POST", `/trips/${tripId}/invite-link`, {});
  await api(member, "POST", `/trips/invites/${encodeURIComponent(new URL(url).searchParams.get("token"))}/accept`, {});
  for (const place of (await api(organizer, "GET", "/locations/catalog?limit=2&q=QA")).items) {
    await api(organizer, "POST", `/trips/${tripId}/locations/selections`, { catalogLocationId: place.id });
  }
  await api(organizer, "POST", `/trips/${tripId}/budget/expenses`, { category_id: "food", title: "Lunch", amount: 51 });
  await api(member, "POST", `/trips/${tripId}/budget/expenses`, { category_id: "food", title: "Dinner of the member", amount: 77 });
});

test.afterAll(async () => {
  if (tripId) await api(organizer, "DELETE", `/trips/${tripId}`);
});

test("files from the route screen hold the map and the personal budget", async ({ page }) => {
  await enter(page, `/ru/dashboard/trip/${tripId}/route`);
  await ready(page);
  await expect(page.locator(".leaflet-container")).toBeVisible();

  const sheets = await sheetsOf(await save(page, "Скачать Excel"));
  expect(Object.keys(sheets)).toEqual(["Маршрут", "Карта маршрута", "Бюджет"]);
  const [picture] = sheets["Карта маршрута"].pictures;
  const map = await page.locator(".leaflet-container").boundingBox();
  expect(picture.bytes).toBeGreaterThan(1000);
  expect(picture.width / picture.height).toBeCloseTo(map.width / map.height, 1);
  expect(sheets["Бюджет"].rows).toEqual([["Категория", "Стоимость", "Валюта"], ["Еда и напитки", 51, "BYN"], ["Итого", 51, "BYN"]]);

  expect(hasPicture(await save(page, "PDF"))).toBe(true);
  await expect(page.getByText("PDF успешно загружен!")).toBeVisible();
});

test("a phone in list mode saves the files and says that the map is not in them", async ({ page }) => {
  await page.setViewportSize(phone);
  await enter(page, `/ru/dashboard/trip/${tripId}/route`);
  await ready(page);
  const pdf = await save(page, "PDF");
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  expect(hasPicture(pdf)).toBe(false);
  await expect(page.getByText("Файл сохранён без карты маршрута")).toBeVisible();
  await ready(page);
  expect(Object.keys(await sheetsOf(await save(page, "Скачать Excel")))).toEqual(["Маршрут", "Бюджет"]);

  await page.getByRole("tab", { name: "Карта", exact: true }).click();
  await expect(page.locator(".leaflet-container")).toBeVisible();
  await expect.poll(async () => hasPicture(await save(page, "PDF")), { timeout: 60_000 }).toBe(true);
});

test("a map that never finishes loading does not keep the button waiting", async ({ page }) => {
  await page.route(/\/\d+\/\d+\/\d+(@2x)?\.png/, () => {}); // map tiles without an answer
  await enter(page, `/ru/dashboard/trip/${tripId}/route`);
  await ready(page);
  await expect(page.locator(".leaflet-container")).toBeVisible();
  expect(hasPicture(await save(page, "PDF"))).toBe(false);
  await expect(page.getByText("Файл сохранён без карты маршрута")).toBeVisible();
  await ready(page);
});

test("a PDF can be saved after the connection was lost for a moment", async ({ page }) => {
  await enter(page, `/ru/dashboard/trip/${tripId}/settings`);
  await ready(page);
  await page.waitForLoadState("networkidle");
  const scripts = /\/_next\/static\/chunks\//;
  await page.route(scripts, (route) => route.abort());
  await page.getByRole("button", { name: "PDF", exact: true }).click();
  await expect(page.getByText("Ошибка при создании PDF")).toBeVisible({ timeout: 20_000 });
  await page.unroute(scripts);
  await ready(page);
  expect((await save(page, "PDF")).subarray(0, 5).toString()).toBe("%PDF-");
});

test("the preview of a PDF is shown and can be closed on a phone", async ({ page }) => {
  await api(organizer, "PATCH", `/trips/${tripId}`, {
    route: {
      destination: "Brest", description: "Two days", totalDuration: "2 days",
      points: [{ id: "fortress", name: "Fortress", description: "Memorial", category: "culture", coordinates: [52.08, 23.65], estimatedCost: 80 }],
      budget: { transport: 120, accommodation: 200, food: 50, activities: 80, total: 1450 },
    },
  });
  const refused = [];
  page.on("console", (message) => {
    if (/Content Security Policy/.test(message.text())) refused.push(message.text());
  });
  await page.setViewportSize(phone);
  await enter(page, "/en/dashboard/estimates");
  await expect(page.getByText("1,450 BYN").first()).toBeVisible({ timeout: 40_000 });
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "PDF preview" }).click();
  await expect(page.locator('iframe[src^="blob:"]')).toBeVisible({ timeout: 40_000 });
  await page.waitForTimeout(500);
  expect(refused).toEqual([]);

  const close = page.getByRole("button", { name: "Close preview" });
  const box = await close.boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
  await close.click();
  await expect(page.locator('iframe[src^="blob:"]')).toHaveCount(0);

  await page.goto("/be/dashboard/estimates", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("1 450 р.").first()).toBeVisible({ timeout: 40_000 });
});
