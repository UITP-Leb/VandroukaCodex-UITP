import { test, expect } from "./support.mjs";

const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");
/** A source record with coordinates; the tests give it a confirmed date of a coming year. */
const EVENT_ID = "event-2024-004-koncert-v-den-rozhdeniya-vladimira-mulyavina";

function mockCms(page, events) {
  return page.route("**/api/cms/events", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ available: events.length > 0, events }),
  }));
}

const confirmedEdition = (date) => ({
  id: EVENT_ID, title: "Подтверждённый выпуск", description: "Описание", category: "СОБЫТИЙНЫЙ", image: "/events-all/event-002.jpg",
  location: "Минск", latitude: 53.9, longitude: 27.56, eventDate: date, eventEndDate: null,
  sourceYear: Number(date.slice(0, 4)), status: "published", verificationStatus: "verified",
});

test('historical annual festival shown with unconfirmed-date notice in a future year', async ({page}) => {
  await page.clock.install({time:new Date(2027,9,9,12)});
  await mockCms(page, []);
  const response=await page.goto('/ru/events',{waitUntil:'domcontentloaded'});
  expect(response?.status()).toBeLessThan(400);
  await expect(page.getByText('Ежегодное событие · дата уточняется').first()).toBeVisible();
});

test("the Belarusian calendar keeps its own names of months and weekdays", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mockCms(page, []);
  await page.goto("/be", { waitUntil: "load" });
  const calendar = page.locator(".beltrip-landing-events");
  await expect(calendar).toContainText(/студзень|люты|сакавік|красавік|май|чэрвень|ліпень|жнівень|верасень|кастрычнік|лістапад|снежань/i);
  await expect(calendar).not.toContainText(/\bM\d{1,2}\b|январь|декабрь|\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/);
  expect(errors).toEqual([]);
});

test("a visitor signs in before an event goes to a route, and a past edition offers no route", async ({ page }) => {
  await mockCms(page, []);
  await page.goto(`/ru/event/${EVENT_ID}`, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Добавить в маршрут" })).toHaveCount(0);

  await page.unroute("**/api/cms/events");
  await mockCms(page, [confirmedEdition(`${new Date().getFullYear() + 1}-08-12`)]);
  await page.goto(`/ru/event/${EVENT_ID}`, { waitUntil: "networkidle" });
  await expect(page.getByText("дата уточняется")).toHaveCount(0);
  await page.getByRole("button", { name: "Добавить в маршрут" }).click();
  await expect(page).toHaveURL(new RegExp(`/ru/auth\\?redirect=.*${EVENT_ID}`));
});

test("an event goes from its public page to the trip of these days", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1440", "covered once in Chromium");
  test.setTimeout(90_000);
  const account = { email: process.env.QA_ORGANIZER_EMAIL, password: process.env.QA_ORGANIZER_PASSWORD };
  const call = async (method, path, data, token) => {
    const response = await fetch(`${apiBase}/api${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: data && JSON.stringify(data),
    });
    expect(response.ok, `${method} ${path}`).toBe(true);
    return response.json();
  };
  const { accessToken } = await call("POST", "/auth/login", account);
  // A year of its own keeps the trips of other suites out of the choice.
  const year = new Date().getFullYear() + 3;
  const trip = await call("POST", "/trips", { name: "QA event trip" }, accessToken);
  await call("PATCH", `/trips/${trip.id}/creation`, { onboardingCompleted: true, tripType: "solo" }, accessToken);
  await call("PATCH", `/trips/${trip.id}`, { startDate: `${year}-08-10`, endDate: `${year}-08-14` }, accessToken);

  await page.context().addInitScript(() => localStorage.setItem("vandrouka.cookie-consent", "accepted"));
  const signedIn = await page.context().request.post("/api/auth/session", { data: { action: "login", ...account } });
  expect(signedIn.status()).toBe(200);
  await mockCms(page, [confirmedEdition(`${year}-08-12`)]);
  await page.goto(`/ru/event/${EVENT_ID}`, { waitUntil: "networkidle" });
  // The limit of the plan is named, not reported as a failure.
  await page.route(`**/trips/${trip.id}/route`, (route) => route.request().method() === "GET" ? route.continue() : route.fulfill({
    status: 402, contentType: "application/json", body: JSON.stringify({ error: "limit", code: "ROUTE_POINT_LIMIT", maxRoutePoints: 5 }),
  }));
  await page.getByRole("button", { name: "Добавить в маршрут" }).click();
  await expect(page.getByText("На бесплатном тарифе можно добавить не более 5 локаций в маршрут.")).toBeVisible();
  await page.unroute(`**/trips/${trip.id}/route`);
  await page.getByRole("button", { name: "Добавить в маршрут" }).click();
  await expect(page.getByText(/QA event trip/)).toBeVisible();
  const { stops } = await call("GET", `/trips/${trip.id}/route`, undefined, accessToken);
  expect(stops.map((stop) => [stop.name, stop.day])).toEqual([["Подтверждённый выпуск", 3]]);

  // Each failure names its own reason.
  await page.getByRole("button", { name: "Добавить в маршрут" }).click();
  await expect(page.getByText("Уже в маршруте")).toBeVisible();
  await page.route("**/api/auth/session", (route) => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Добавить в маршрут" }).click();
  await expect(page.getByText("Не удалось добавить место в маршрут")).toBeVisible();
});

test("the events page of the cabinet fits the screen and speaks the language of the page", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1440", "covered once in Chromium");
  const signedIn = await page.context().request.post("/api/auth/session", {
    data: { action: "login", email: process.env.QA_MEMBER_EMAIL, password: process.env.QA_MEMBER_PASSWORD },
  });
  expect(signedIn.status()).toBe(200);
  await mockCms(page, []);
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/ru/dashboard/events", { waitUntil: "networkidle" });
    const openAll = await page.getByRole("link", { name: "Посмотреть все", exact: true }).last().boundingBox();
    expect(openAll.x + openAll.width).toBeLessThanOrEqual(width);
  }
  await page.goto("/en/dashboard/events", { waitUntil: "networkidle" });
  const cards = page.locator("main a[href*='/event/']");
  expect(await cards.count()).toBeGreaterThan(100);
  expect((await cards.allInnerTexts()).filter((text) => /[а-яё]/i.test(text))).toEqual([]);
});
