import { test, expect } from "./support.mjs";

/** The pages of one trip without a mouse: cards, moving things, dialogs and sections. */
const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");
const account = { email: process.env.QA_ORGANIZER_EMAIL, password: process.env.QA_ORGANIZER_PASSWORD };

test.describe.configure({ mode: "serial" });
test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1440", "covered once in Chromium");
  test.setTimeout(90_000);
  await page.route(/router\.project-osrm\.org/, (route) => route.abort());
});

let token;
let tripId;

async function api(method, path, data) {
  const response = await fetch(`${apiBase}/api${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

async function open(page, section, locale = "ru") {
  await page.context().addInitScript(() => localStorage.setItem("vandrouka.cookie-consent", "accepted"));
  const response = await page.context().request.post("/api/auth/session", { data: { action: "login", ...account } });
  expect(response.status()).toBe(200);
  await page.goto(`/${locale}/dashboard/trip/${tripId}/${section}`, { waitUntil: "domcontentloaded" });
}

test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.name !== "chromium-1440") return;
  token = (await api("POST", "/auth/login", account)).accessToken;
  ({ id: tripId } = await api("POST", "/trips", { name: "QA keyboard" }));
  await api("PATCH", `/trips/${tripId}/creation`, { onboardingCompleted: true, tripType: "friends" });
  await api("PATCH", `/trips/${tripId}`, { startDate: "2027-06-07", endDate: "2027-06-11" });
  const stop = (id, name, coordinates) => ({
    id, type: "custom", day: 1, time: "10:00", name, coordinates, source: "user-choice", description: "",
  });
  const leg = (fromStopId, toStopId) => ({ fromStopId, toStopId, mode: "drive", duration: "—", distance: "—" });
  await api("PUT", `/trips/${tripId}/route`, {
    stops: [stop("a", "Ратуша", [53.9033, 27.5565]), stop("b", "Парк", [53.915, 27.565]), stop("c", "Замок", [53.4513, 26.4729])],
    legs: [leg("a", "b"), leg("b", "c")],
  });
  await api("PUT", `/trips/${tripId}/calendar/events`, {
    id: "cal-manual-keys", type: "restaurant", title: "Обед у реки", date: "2027-06-08", time: "13:00", lines: [{ key: "", fallback: "13:00" }],
  });
});

test.afterAll(async () => {
  if (tripId) await api("DELETE", `/trips/${tripId}`).catch(() => undefined);
});

test("the buttons inside a route card answer to the keyboard, and so does the card", async ({ page }) => {
  await open(page, "route");
  const card = page.locator('[data-alesya-target="route-timeline"] article').filter({ hasText: "Парк" });
  await expect(card).toBeVisible({ timeout: 30_000 });
  const more = card.getByRole("button", { name: "Ещё", exact: true });
  for (const key of ["Enter", "Space"]) {
    await more.focus();
    await page.keyboard.press(key);
    await expect(page.getByRole("button", { name: "Изменить время" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Изменить время" })).toHaveCount(0);
  }
  const last = page.locator('[data-alesya-target="route-timeline"] article').filter({ hasText: "Замок" });
  await last.focus();
  await page.keyboard.press("Enter");
  await expect(last).toHaveAttribute("aria-pressed", "true");
});

test("a stop of the route is moved with the keyboard and stays there", async ({ page }) => {
  await open(page, "route");
  const handle = page.locator('[class*="timelineItem"]').filter({ hasText: "Ратуша" }).locator('[class*="routeDragHandle"]').first();
  await expect(handle).toBeVisible({ timeout: 30_000 });
  await handle.focus();
  await page.keyboard.press("Space");
  await expect(page.locator('[id^="DndLiveRegion"]')).toHaveText("Ратуша: взято");
  await page.waitForTimeout(300);
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[id^="DndLiveRegion"]')).toHaveText("Ратуша: новое место — Парк");
  await page.waitForTimeout(300);
  await page.keyboard.press("Space");
  await expect.poll(async () => (await api("GET", `/trips/${tripId}/route`)).stops.map(({ name }) => name)).toEqual(["Парк", "Ратуша", "Замок"]);
});

test("an event of the calendar opens and moves with the keyboard", async ({ page }) => {
  await open(page, "calendar");
  const day = (date) => page.locator(`[data-date="${date}"]`);
  const title = page.getByRole("button", { name: "Обед у реки", exact: true });
  await expect(day("2027-06-08").getByText("Обед у реки")).toBeVisible({ timeout: 30_000 });
  await title.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const handle = (date) => day(date).locator("article").filter({ hasText: "Обед у реки" }).getByRole("button", { name: "Переместить событие" });
  await handle("2027-06-08").focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  await page.keyboard.press("ArrowRight");
  await expect(day("2027-06-09").getByText("Обед у реки")).toBeVisible();
  await page.waitForTimeout(300);
  await page.keyboard.press("Space");
  const saved = async () => JSON.stringify(await api("GET", `/trips/${tripId}/calendar`));
  await expect.poll(saved).toMatch(/2027-06-09[^{}]*Обед у реки|Обед у реки[^{}]*2027-06-09/);
  // The next key press belongs to the moved event, never to its delete button.
  await expect(handle("2027-06-09")).toBeFocused();
});

test("the places of the wizard are moved with the keyboard, their window survives a selection", async ({ page }) => {
  const { items } = await api("GET", "/locations/catalog?limit=3");
  const places = items.slice(0, 3).map((place, order) => ({ placeId: place.id, order }));
  const { id } = await api("POST", "/trips", { name: "QA keyboard draft", description: "" });
  try {
    await api("PATCH", `/trips/${id}/creation`, {
      onboardingCompleted: false, tripType: "solo", step: "routePlanning",
      travelDates: { departureDate: "2027-06-07", returnDate: "2027-06-10", flexibleDates: false },
      routePlanning: { routeInitialized: true, selectedRouteStops: places },
    });
    await open(page, "route");
    await page.goto("/ru/onboarding", { waitUntil: "domcontentloaded" });
    const handles = page.getByRole("button", { name: "Изменить порядок", exact: true });
    await expect(handles).toHaveCount(3, { timeout: 30_000 });
    await handles.first().focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(300);
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(300);
    await page.keyboard.press("Space");
    const order = async () => (await api("GET", `/trips/${id}/creation`)).routePlanning.selectedRouteStops.map((stop) => stop.placeId);
    await expect.poll(order, { timeout: 15_000 }).toEqual([1, 0, 2].map((index) => places[index].placeId));

    await page.locator('[class*="stopBody"]').first().click();
    const dialog = page.getByRole("dialog", { name: items[1].name });
    await expect(dialog).toBeVisible();
    const [title, frame] = [await dialog.getByRole("heading").first().boundingBox(), await dialog.boundingBox()];
    await page.mouse.move(title.x + 20, title.y + title.height / 2);
    await page.mouse.down();
    await page.mouse.move(frame.x - 60, title.y + title.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    await expect(dialog).toBeVisible();
    await page.mouse.click(frame.x - 60, frame.y + 20);
    await expect(dialog).toHaveCount(0);
  } finally {
    await api("DELETE", `/trips/${id}`).catch(() => undefined);
  }
});

test("selecting text past the edge of a dialog keeps it open, a click beside it closes it", async ({ page }) => {
  await open(page, "calendar");
  await page.locator('[data-date="2027-06-10"]').getByRole("button", { name: "Добавить событие" }).first().click({ timeout: 30_000 });
  const dialog = page.getByRole("dialog");
  const field = dialog.getByLabel("Название", { exact: true });
  await field.fill("Прогулка по набережной");
  const [box, frame] = [await field.boundingBox(), await dialog.boundingBox()];
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(frame.x - 60, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(field).toHaveValue("Прогулка по набережной");
  await page.mouse.click(frame.x - 60, frame.y + 20);
  await expect(dialog).toHaveCount(0);
});

test("a section of the trip opens in a tab of its own with Ctrl, in this one without", async ({ page }) => {
  await open(page, "calendar");
  const budget = page.locator("nav").getByRole("link", { name: "Бюджет" });
  await expect(budget).toBeVisible({ timeout: 30_000 });
  const [tab] = await Promise.all([page.context().waitForEvent("page"), budget.click({ modifiers: ["ControlOrMeta"] })]);
  await expect(tab).toHaveURL(/\/budget$/);
  await tab.close();
  await expect(page).toHaveURL(/\/calendar$/);
  await budget.click();
  await expect(page).toHaveURL(/\/budget$/, { timeout: 20_000 });
});
