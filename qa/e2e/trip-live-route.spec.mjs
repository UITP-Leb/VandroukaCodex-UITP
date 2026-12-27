import { test, expect } from "./support.mjs";

/** Two members of one trip: what the open page of the first shows while the second changes the trip. */
const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");

test.describe.configure({ mode: "serial" });
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1440", "covered once in Chromium");
  test.setTimeout(90_000);
});

const tripName = `Live route ${Date.now()}`;
let organizer;
let member;
let places;
let tripId;

async function api(person, method, path, data) {
  const response = await fetch(`${apiBase}/api${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${person.token}` },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

async function signInByApi(email, password) {
  const response = await fetch(`${apiBase}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const { accessToken, user } = await response.json();
  return { email, password, token: accessToken, id: user.id };
}

async function joinTrip(person) {
  const { url } = await api(organizer, "POST", `/trips/${tripId}/invite-link`, {});
  await api(person, "POST", `/trips/invites/${encodeURIComponent(new URL(url).searchParams.get("token"))}/accept`, {});
}

const choose = (person, place) => api(person, "POST", `/trips/${tripId}/locations/selections`, { catalogLocationId: place.id });
const savedRoute = () => api(organizer, "GET", `/trips/${tripId}/route`);
const timeline = (page) => page.locator('[data-alesya-target="route-timeline"]');

/** Signs the page in without the sign-in screen, which has its own tests, and follows its live connections. */
async function enter(page, person, section) {
  const live = { opened: 0, open: 0 };
  page.on("websocket", (socket) => {
    if (!socket.url().includes(`tripId=${tripId}`)) return;
    live.opened += 1;
    live.open += 1;
    socket.on("close", () => (live.open -= 1));
  });
  await page.context().addInitScript(() => {
    localStorage.setItem("vandrouka.cookie-consent", "accepted");
    // The closed QA network makes Chromium report that it is offline.
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  });
  const response = await page.context().request.post("/api/auth/session", {
    data: { action: "login", email: person.email, password: person.password },
  });
  expect(response.status()).toBe(200);
  await page.goto(`/ru/dashboard/trip/${tripId}${section}`, { waitUntil: "domcontentloaded" });
  return live;
}

test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.name !== "chromium-1440") return;
  organizer = await signInByApi(process.env.QA_ORGANIZER_EMAIL, process.env.QA_ORGANIZER_PASSWORD);
  member = await signInByApi(process.env.QA_MEMBER_EMAIL, process.env.QA_MEMBER_PASSWORD);
  places = (await api(organizer, "GET", "/locations/catalog?limit=3&q=QA")).items;
  ({ id: tripId } = await api(organizer, "POST", "/trips", { name: tripName }));
  await api(organizer, "PATCH", `/trips/${tripId}/creation`, { onboardingCompleted: true, tripType: "friends" });
  await api(organizer, "PATCH", `/trips/${tripId}`, { startDate: "2027-03-01", endDate: "2027-03-05" });
  await joinTrip(member);
  await choose(organizer, places[0]);
});

test("a place of another member appears on the open route, one connection serves all pages", async ({ page }) => {
  const live = await enter(page, organizer, "/route");
  await expect(timeline(page).getByText(places[0].name).first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => live.open).toBe(1);

  await choose(member, places[1]);
  await expect(timeline(page).getByText(places[1].name).first()).toBeVisible();
  expect(live.opened).toBe(1);

  await page.getByRole("link", { name: "Календарь" }).first().click();
  await expect(page.locator('[data-alesya-target="calendar-grid"]').getByText(places[1].name).first()).toBeVisible();
  expect(live).toEqual({ opened: 1, open: 1 });

  await page.getByRole("link", { name: "Чат" }).first().click();
  await expect(page.locator("textarea, [contenteditable=true]").first()).toBeVisible();
  await expect.poll(() => live).toEqual({ opened: 2, open: 1 });
});

test("an edit of an outdated route keeps the stop another member has added", async ({ page }) => {
  await page.routeWebSocket(/\/ws\?/, () => {});
  await enter(page, organizer, "/route");
  await expect(timeline(page).getByText(places[1].name).first()).toBeVisible({ timeout: 30_000 });
  // The page does not learn about the new stop.
  await page.route(new RegExp(`/trips/${tripId}/route$`), (route) =>
    route.request().method() === "GET" ? route.abort() : route.fallback());
  await choose(member, places[2]);

  const card = timeline(page).locator("article").filter({ hasText: places[0].name });
  await card.getByRole("button", { name: "Ещё", exact: true }).dispatchEvent("click");
  await page.getByRole("button", { name: "Изменить время" }).click();
  await page.getByRole("dialog").locator("input").first().fill("08:15");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByText("Время обновлено")).toBeVisible();

  const { stops } = await savedRoute();
  expect(stops.find((stop) => stop.placeId === places[0].id).time).toBe("08:15");
  expect(stops.map((stop) => stop.placeId)).toEqual(expect.arrayContaining(places.slice(0, 3).map(({ id }) => id)));
});

test("a route that did not load is not shown as empty and can be loaded again", async ({ page }) => {
  let isBroken = true;
  await page.route(new RegExp(`/trips/${tripId}/(route$|workspace)`), (route) =>
    isBroken ? route.fulfill({ status: 500, json: { error: "unavailable" } }) : route.fallback());
  await enter(page, organizer, "/route");
  await expect(page.getByText("Не удалось загрузить маршрут")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Маршрут пока пуст")).toHaveCount(0);

  isBroken = false;
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(timeline(page).getByText(places[0].name).first()).toBeVisible();
});

test("a calendar point joins the saved route also when the page could not load it", async ({ page }) => {
  const before = (await savedRoute()).stops.map((stop) => stop.id);
  let isBroken = true;
  await page.route(new RegExp(`/trips/${tripId}/(route$|workspace)`), (route) =>
    isBroken && route.request().method() === "GET"
      ? route.fulfill({ status: 500, json: { error: "unavailable" } })
      : route.fallback());
  await enter(page, organizer, "/calendar");
  const grid = page.locator('[data-alesya-target="calendar-grid"]');
  await expect(grid.getByText(places[0].name).first()).toBeVisible({ timeout: 30_000 });
  await grid.locator('[data-date="2027-03-02"]').getByRole("button", { name: /Добавить событие/ }).last().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Название").fill("Встреча у моста");
  await dialog.getByRole("button", { name: "Добавить", exact: true }).click();
  const map = dialog.locator(".leaflet-container");
  await expect(map).toBeVisible();
  await map.click({ position: { x: 120, y: 120 } });
  isBroken = false;
  await dialog.getByRole("button", { name: "Подтвердить", exact: true }).click();
  await expect(page.getByText("Событие добавлено")).toBeVisible();

  const { stops } = await savedRoute();
  expect(stops.map((stop) => stop.id)).toEqual(expect.arrayContaining(before));
  expect(stops).toHaveLength(before.length + 1);
  expect(stops.some((stop) => stop.name.includes("Встреча у моста"))).toBe(true);
});

test("a catalog stop that nobody has chosen can be taken off the route", async ({ page }) => {
  const route = await savedRoute();
  const [first] = route.stops;
  const [other] = (await api(organizer, "GET", "/locations/catalog?limit=4&q=QA")).items.slice(3);
  const stray = { ...first, id: "stray", placeId: other.id, place_id: other.id, name: "Old stop", day: 5, time: "23:00" };
  await api(organizer, "PUT", `/trips/${tripId}/route`, { stops: [...route.stops, stray], legs: [] });
  await enter(page, organizer, "/route");
  const card = timeline(page).locator("article").filter({ hasText: "Old stop" });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole("button", { name: "Ещё", exact: true }).dispatchEvent("click");
  await page.getByRole("button", { name: "Убрать из маршрута" }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await savedRoute()).stops.map((stop) => stop.name)).toEqual(route.stops.map((stop) => stop.name));
});

for (const [name, section] of [["route", "/route"], ["chat", ""]]) {
  test(`a member taken out during a break of the connection learns it afterwards on the ${name} page`, async ({ page }) => {
    let isDown = false;
    const connections = [];
    await page.routeWebSocket(/\/ws\?/, (socket) => {
      if (isDown) return socket.close({ code: 1011 });
      connections.push(socket);
      socket.connectToServer();
    });
    await enter(page, member, section);
    await expect(page.getByRole("heading", { name: tripName }).or(page.getByText(tripName)).first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => connections.length).toBeGreaterThan(0);
    isDown = true;
    await Promise.all(connections.map((socket) => socket.close({ code: 1011 })));
    await api(organizer, "DELETE", `/trips/${tripId}/members/${member.id}`);
    try {
      isDown = false;
      await expect(page.getByText("Поездка не найдена")).toBeVisible({ timeout: 20_000 });
    } finally {
      await joinTrip(member);
      await choose(member, places[2]);
    }
  });
}

test("a member who was taken out and a deleted trip leave the open page", async ({ page }) => {
  await enter(page, member, "/route");
  await expect(timeline(page).getByText(places[2].name).first()).toBeVisible({ timeout: 30_000 });
  await api(organizer, "DELETE", `/trips/${tripId}/members/${member.id}`);
  await expect(page.getByText("Поездка не найдена")).toBeVisible();
  // The place that only this member had chosen left the route with them.
  expect((await savedRoute()).stops.map((stop) => stop.placeId)).not.toContain(places[2].id);

  await page.context().clearCookies();
  await enter(page, organizer, "");
  await expect(page.locator("textarea, [contenteditable=true]").first()).toBeVisible({ timeout: 30_000 });
  await api(organizer, "DELETE", `/trips/${tripId}`);
  await expect(page.getByText("Поездка не найдена")).toBeVisible();
  await page.getByRole("button", { name: "Все поездки" }).click();
  await expect(page).toHaveURL(/\/dashboard\/trips/);
  await expect(page.getByText(tripName)).toHaveCount(0);
});
