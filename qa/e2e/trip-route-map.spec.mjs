import { test, expect } from "./support.mjs";

/** The route page of one trip: its cards, the transport of its legs and its map at several widths. */
const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");

test.describe.configure({ mode: "serial" });
test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1440", "covered once in Chromium at several widths");
  test.setTimeout(90_000);
  // The page draws straight lines while the road service is unavailable.
  await page.route(/router\.project-osrm\.org/, (route) => route.abort());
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

const savedRoute = () => api("GET", `/trips/${tripId}/route`);
const stopCard = (page, name) => page.locator('[data-alesya-target="route-timeline"] article').filter({ hasText: name });
const marker = (page, name) => page.locator(".leaflet-marker-icon").filter({ hasText: name }).locator(".route-map-marker__dot");
const mapCard = (page) => page.locator('.leaflet-container [class*="MapPointCard_card__"]');

async function openRoute(page, width, height) {
  await page.setViewportSize({ width, height });
  await page.context().addInitScript(() => localStorage.setItem("vandrouka.cookie-consent", "accepted"));
  const response = await page.context().request.post("/api/auth/session", {
    data: { action: "login", email: process.env.QA_ORGANIZER_EMAIL, password: process.env.QA_ORGANIZER_PASSWORD },
  });
  expect(response.status()).toBe(200);
  await page.goto(`/ru/dashboard/trip/${tripId}/route`, { waitUntil: "domcontentloaded" });
  await expect(stopCard(page, "Ратуша")).toBeVisible({ timeout: 30_000 });
}

test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.name !== "chromium-1440") return;
  organizer = await api("POST", "/auth/login", {
    email: process.env.QA_ORGANIZER_EMAIL,
    password: process.env.QA_ORGANIZER_PASSWORD,
  });
  ({ id: tripId } = await api("POST", "/trips", { name: "QA route map" }));
  await api("PATCH", `/trips/${tripId}/creation`, { onboardingCompleted: true, tripType: "friends" });
  await api("PATCH", `/trips/${tripId}`, { startDate: "2027-06-10", endDate: "2027-06-14" });
  const stop = (id, day, name, coordinates) => ({
    id, type: "custom", day, time: "10:00", name, coordinates, source: "user-choice",
    description: "Где встретиться, что взять с собой и сколько времени оставить на прогулку вокруг.",
  });
  const leg = (fromStopId, toStopId, mode) => ({ fromStopId, toStopId, mode, duration: "—", distance: "—" });
  await api("PUT", `/trips/${tripId}/route`, {
    stops: [
      stop("a", 1, "Ратуша", [53.9033, 27.5565]),
      stop("b", 2, "Парк", [53.915, 27.565]),
      stop("c", 3, "Замок", [53.4513, 26.4729]),
    ],
    legs: [leg("a", "b", "walk"), leg("b", "c", "drive")],
  });
});

test.afterAll(async () => {
  if (tripId) await api("DELETE", `/trips/${tripId}`).catch(() => undefined);
});

test("the chosen transport of a short way stays on the page", async ({ page }) => {
  await openRoute(page, 1440, 900);
  await page.getByRole("button", { name: /Пешком.*1\.5 км/ }).click();
  await page.getByRole("dialog").getByText("На авто").click();
  await expect(page.getByText("Транспорт обновлён")).toBeVisible();
  await expect(page.getByRole("button", { name: /На авто.*1\.5 км/ })).toBeVisible();
  expect((await savedRoute()).legs.map(({ mode }) => mode)).toEqual(["drive", "drive"]);
});

for (const [width, height] of [[1440, 900], [820, 1180], [390, 844]]) {
  test(`the menu, the map and its card work at ${width}px`, async ({ page }) => {
    await openRoute(page, width, height);
    await stopCard(page, "Парк").getByRole("button", { name: "Ещё", exact: true }).click({ timeout: 5_000 });
    await expect(page.getByRole("button", { name: "Изменить время" })).toBeVisible();
    // Escape closes the menu and the card of the map. The same stop opens its card again.
    await page.keyboard.press("Escape");
    await expect(mapCard(page)).toHaveCount(0);
    await stopCard(page, "Парк").click();

    if (width < 1024) await page.getByRole("tab", { name: "Карта" }).click();
    const map = page.locator(".leaflet-container");
    await expect(mapCard(page)).toBeVisible();
    await expect(map.locator(".leaflet-control-attribution")).toBeVisible();
    await expect(map.locator(".leaflet-control-attribution")).toContainText("OpenStreetMap");
    // The map flies to the stop and its card has to fit in above the marker.
    await expect.poll(async () => {
      const [card, frame] = [await mapCard(page).boundingBox(), await map.boundingBox()];
      return frame.height > 200 && card.y >= frame.y && card.x >= frame.x && card.x + card.width <= frame.x + frame.width;
    }).toBe(true);
    await mapCard(page).getByRole("button", { name: "Закрыть" }).click({ timeout: 5_000 });
    await expect(mapCard(page)).toHaveCount(0);

    const before = await map.locator(".leaflet-proxy").getAttribute("style");
    await page.getByRole("button", { name: "Zoom in" }).click({ timeout: 5_000 });
    await expect.poll(() => map.locator(".leaflet-proxy").getAttribute("style")).not.toBe(before);
  });
}

test("leaving the page while its map still zooms writes no error", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openRoute(page, 1440, 900);
  await expect(mapCard(page)).toBeVisible();
  await page.waitForTimeout(700); // the first look at the route has ended
  await page.evaluate(async () => {
    const calendar = document.querySelector('a[href$="/calendar"]');
    document.querySelector(".leaflet-control-zoom-in").click();
    while (!document.querySelector(".leaflet-zoom-anim")) await new Promise(requestAnimationFrame);
    calendar.click();
  });
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.locator(".leaflet-container")).toHaveCount(0);
  await page.waitForTimeout(500); // a zoom lasts a quarter of a second
  expect(errors).toEqual([]);
});

test("a marker that was not selected can be dragged to another place", async ({ page }) => {
  await openRoute(page, 1440, 900);
  await mapCard(page).getByRole("button", { name: "Закрыть" }).click();
  await expect(mapCard(page)).toHaveCount(0);
  for (let step = 0; step < 3; step += 1) {
    await page.getByRole("button", { name: "Zoom out" }).click();
    await page.waitForTimeout(400);
  }
  const center = async (name) => {
    const box = await marker(page, name).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const [from, to] = [await center("Замок"), await center("Ратуша")];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 5, from.y + 5);
  await page.mouse.move(to.x + 10, to.y + 5, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await savedRoute()).stops.map(({ name }) => name).indexOf("Замок")).toBeLessThan(2);
});

test("a stop from the catalog shows its photo in the list, in its details and on the map", async ({ page }) => {
  await api("PUT", `/trips/${tripId}/route`, {
    stops: [
      { id: "a", type: "custom", day: 1, time: "10:00", name: "Ратуша", coordinates: [53.9033, 27.5565], source: "user-choice" },
      {
        id: "mir", type: "attraction", placeId: "qa-poi-mir-culture", day: 1, time: "12:00", name: "Мирский замок",
        coordinates: [53.4515, 26.4731], source: "user-choice", image: "/api/locations/catalog/qa-poi-mir-culture/photo.webp",
      },
    ],
    legs: [],
  });
  await openRoute(page, 1440, 900);
  const loaded = (scope) => expect.poll(() => scope.locator("img").first().evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
  const card = stopCard(page, "Мирский замок");
  await loaded(card);
  await card.click();
  await expect(mapCard(page)).toContainText("Мирский замок");
  await loaded(mapCard(page));
  await mapCard(page).getByRole("button", { name: "Подробнее" }).click();
  await loaded(page.getByRole("dialog"));
});
