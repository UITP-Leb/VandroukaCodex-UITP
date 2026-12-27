import { test, expect } from "./support.mjs";

/**
 * Trip settings and members in the browser: a success notice appears only for what the server
 * has saved, and nobody is removed without a question. Every run works in trips of its own.
 */
const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");

test.describe.configure({ mode: "serial" });
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1440", "covered once in Chromium");
  test.setTimeout(90_000);
});

let people;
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
  const body = await response.json();
  return { email, password, token: body.accessToken, id: body.user.id, name: body.user.name };
}

async function join(person) {
  const { url } = await api(people.organizer, "POST", `/trips/${tripId}/invite-link`, {});
  await api(person, "POST", `/trips/invites/${encodeURIComponent(new URL(url).searchParams.get("token"))}/accept`, {});
}

const savedTrip = () => api(people.organizer, "GET", `/trips/${tripId}`);
const isMember = async (person) => (await savedTrip()).members.some(({ id }) => id === person.id);

/** Signs the page in without the sign-in screen, which has its own tests. */
async function enter(page, person, path) {
  await page.context().addInitScript(() => {
    localStorage.setItem("vandrouka.cookie-consent", "accepted");
    // The closed QA network makes Chromium report that it is offline.
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  });
  const response = await page.context().request.post("/api/auth/session", {
    data: { action: "login", email: person.email, password: person.password },
  });
  expect(response.status()).toBe(200);
  await page.goto(path, { waitUntil: "domcontentloaded" });
}

test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.name !== "chromium-1440") return;
  people = {
    organizer: await signInByApi(process.env.QA_ORGANIZER_EMAIL, process.env.QA_ORGANIZER_PASSWORD),
    member: await signInByApi(process.env.QA_MEMBER_EMAIL, process.env.QA_MEMBER_PASSWORD),
  };
  tripId = (await api(people.organizer, "POST", "/trips", { name: "QA members" })).id;
  await api(people.organizer, "PATCH", `/trips/${tripId}/creation`, { onboardingCompleted: true, tripType: "friends" });
  await api(people.organizer, "PATCH", `/trips/${tripId}`, { startDate: "2027-08-10", endDate: "2027-08-14" });
  await join(people.member);
});

test.afterAll(async () => {
  if (tripId) await api(people.organizer, "DELETE", `/trips/${tripId}`).catch(() => undefined);
});

test("cleared trip dates are not reported as saved", async ({ page }) => {
  await enter(page, people.organizer, `/ru/dashboard/trip/${tripId}/settings`);
  const [start, end] = [page.getByLabel("Начало", { exact: true }), page.getByLabel("Конец", { exact: true })];
  await expect(start).toHaveValue("2027-08-10", { timeout: 30_000 });
  const save = page.getByRole("button", { name: "Сохранить", exact: true });

  await start.fill("");
  await end.fill("");
  await save.click();
  await expect(page.getByText("Укажите обе даты поездки").first()).toBeVisible();
  await start.fill("2027-08-11");
  await save.click();
  await expect(save).toBeEnabled();
  expect((await savedTrip()).start_date).toContain("2027-08-10");

  await end.fill("2027-08-15");
  await save.click();
  await expect(page.getByText("Настройки сохранены")).toBeVisible();
  await expect.poll(async () => (await savedTrip()).end_date).toContain("2027-08-15");
});

test("a member is removed only after the question is answered", async ({ page }) => {
  await enter(page, people.organizer, `/ru/dashboard/trip/${tripId}/settings`);
  await page.getByRole("button", { name: "Участники", exact: true }).click({ timeout: 30_000 });
  const trash = page.getByRole("button", { name: "Удалить участника", exact: true }).first();
  const dialog = page.getByRole("dialog", { name: "Удалить участника?" });
  const confirm = dialog.getByRole("button", { name: "Удалить участника", exact: true });

  await trash.click();
  await expect(dialog).toContainText(people.member.name);
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await isMember(people.member)).toBe(true);

  const removal = `**/trips/${tripId}/members/${people.member.id}`;
  await page.route(removal, (route) => route.fulfill({ status: 500, json: { error: "unavailable" } }));
  await trash.click();
  await confirm.click();
  await expect(page.getByText("Не удалось удалить участника")).toBeVisible();
  await expect(dialog).toBeVisible();
  expect(await isMember(people.member)).toBe(true);

  await page.unroute(removal);
  await confirm.click();
  await expect(page.getByText("Участник удалён", { exact: true })).toBeVisible();
  await expect(trash).toHaveCount(0);
  expect(await isMember(people.member)).toBe(false);
});

test("the member card in the chat asks as well, also on a phone", async ({ page }) => {
  await join(people.member);
  await page.setViewportSize({ width: 390, height: 844 });
  await enter(page, people.organizer, `/ru/dashboard/trip/${tripId}`);
  await page.getByRole("button", { name: "Участники чата" }).first().click({ timeout: 30_000 });
  await page.getByRole("button", { name: new RegExp(people.member.name) }).first().click();
  await page.getByRole("button", { name: "Убрать из группы" }).click();
  const dialog = page.getByRole("dialog", { name: "Удалить участника?" });
  await expect(dialog).toContainText(people.member.name);
  expect(await isMember(people.member)).toBe(true);
  await dialog.getByRole("button", { name: "Удалить участника", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Удалить участника?" })).toHaveCount(0);
  await expect.poll(() => isMember(people.member)).toBe(false);
});

test("preferences stay after a reload and reach the group", async ({ page }) => {
  await join(people.member);
  await enter(page, people.member, "/ru/dashboard/groups");
  const open = async () => {
    await page.getByRole("option", { name: /QA members/ }).first().click({ timeout: 30_000 });
    await page.getByRole("tab", { name: "Группа" }).or(page.getByRole("button", { name: "Группа", exact: true })).first().click();
    await page.getByRole("button", { name: "Предпочтения участника" }).first().click();
  };
  await open();
  const diet = page.getByPlaceholder("вегетарианец, без глютена...");
  await diet.fill("без орехов");
  await page.locator('[class*="prefsSaveBtn"]').first().click();
  await expect(page.getByText("Предпочтения сохранены")).toBeVisible();
  const saved = (await savedTrip()).members.find(({ id }) => id === people.member.id);
  expect(saved.preferences.dietaryRestrictions).toBe("без орехов");

  await page.reload({ waitUntil: "domcontentloaded" });
  await open();
  await expect(diet).toHaveValue("без орехов");
});

test("unread messages are shown outside the chat", async ({ page }) => {
  await api(people.member, "POST", `/trips/${tripId}/messages`, { text: "Где встречаемся?" });
  await enter(page, people.organizer, `/ru/dashboard/trip/${tripId}/settings`);
  const badge = page.locator('[class*="unreadBadge"]').first();
  await expect(badge).toBeVisible({ timeout: 30_000 });
  const before = Number(await badge.innerText());
  await api(people.member, "POST", `/trips/${tripId}/messages`, { text: "Я уже еду" });
  await expect(badge).toHaveText(String(before + 1));

  await page.getByRole("link", { name: /Чат|Обсуждение/ }).first().click();
  await expect(page.getByText("Я уже еду", { exact: true }).first()).toBeVisible();
  await expect.poll(async () => (await api(people.organizer, "GET", `/trips/${tripId}/messages/read`)).unread_count).toBe(0);
  await page.getByRole("link", { name: "Настройки" }).first().click();
  await expect(page.getByLabel("Начало", { exact: true })).toBeVisible();
  await expect(badge).toHaveCount(0);
});

test("a notification mark that did not reach the server goes out with the next one", async ({ page }) => {
  const saved = async () => (await api(people.organizer, "GET", "/notifications/state")).deletedIds;
  await api(people.organizer, "PATCH", `/trips/${tripId}`, { route: { destination: "Минск", points: [], totalDuration: "", description: "" } });
  await api(people.organizer, "POST", `/trips/${tripId}/invite-link`, {});
  await enter(page, people.organizer, "/ru/dashboard/trips");
  let isDown = true;
  await page.route("**/notifications/state", (route) =>
    isDown && route.request().method() === "PUT" ? route.fulfill({ status: 503, json: { error: "unavailable" } }) : route.continue());
  await page.getByRole("button", { name: /Уведомления/ }).first().click({ timeout: 30_000 });
  const panel = page.getByRole("dialog", { name: "Уведомления" });
  const removeNotice = async (text) => {
    const notice = panel.locator('[class*="item__"]').filter({ hasText: text }).first();
    const answered = page.waitForResponse((response) => response.url().endsWith("/notifications/state") && response.request().method() === "PUT");
    await notice.getByRole("button", { name: /Удалить/ }).click();
    await answered;
  };
  await removeNotice("По ссылке в поездку «QA members»");
  expect((await saved()).some((id) => id.includes(tripId))).toBe(false);
  isDown = false;
  await removeNotice("Минск");
  await expect.poll(async () => (await saved()).filter((id) => id.includes(tripId)).length).toBe(2);
});

test("a shared route that did not load can be asked for again", async ({ page }) => {
  const { url } = await api(people.organizer, "POST", `/trips/${tripId}/share-link`, {});
  const path = new URL(url).pathname;
  const request = "**/trips/shared/**";
  await page.route(request, (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }));
  await page.goto(`/ru${path}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Не удалось загрузить маршрут")).toBeVisible({ timeout: 30_000 });
  await page.unroute(request);
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByRole("heading", { name: "QA members" })).toBeVisible();

  await page.goto("/ru/shared-trip/not-a-token", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Маршрут недоступен")).toBeVisible({ timeout: 30_000 });
});
