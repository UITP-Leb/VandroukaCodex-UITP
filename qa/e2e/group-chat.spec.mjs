import { test, expect } from "./support.mjs";

/**
 * The group chat in the browser: what arrives, what is kept after a lost connection
 * and what must not leave the page. Every run works in trips of its own.
 */
const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");
const WS = /\/ws\?/;

test.describe.configure({ mode: "serial" });
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-1440", "covered once in Chromium");
  test.setTimeout(90_000);
});

let people;
let talkTrip;
let longTrip;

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

const say = (person, tripId, text) => api(person, "POST", `/trips/${tripId}/messages`, { text });

async function signInByApi(email, password) {
  const response = await fetch(`${apiBase}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const body = await response.json();
  return { email, password, token: body.accessToken, id: body.user.id, name: body.user.name };
}

async function createGroup(name) {
  const { id } = await api(people.organizer, "POST", "/trips", { name });
  await api(people.organizer, "PATCH", `/trips/${id}/creation`, { onboardingCompleted: true, tripType: "friends" });
  const { url } = await api(people.organizer, "POST", `/trips/${id}/invite-link`, {});
  await api(people.member, "POST", `/trips/invites/${encodeURIComponent(new URL(url).searchParams.get("token"))}/accept`, {});
  return id;
}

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

/** Records the chat connections of a page and can break or refuse them. */
async function watchSockets(page) {
  const sockets = [];
  const control = { refuse: false, sockets, open: () => sockets.filter((socket) => socket.isOpen) };
  await page.routeWebSocket(WS, (ws) => {
    const url = new URL(ws.url());
    const entry = { tripId: url.searchParams.get("tripId"), token: url.searchParams.get("token"), sent: [], isOpen: false };
    sockets.push(entry);
    if (control.refuse) {
      void ws.close({ code: 1011 });
      return;
    }
    entry.isOpen = true;
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      entry.sent.push(JSON.parse(String(message)));
      server.send(message);
    });
    ws.onClose((code, reason) => {
      entry.isOpen = false;
      void server.close({ code: code === 1005 ? 1000 : code, reason });
    });
    server.onClose((code, reason) => {
      entry.isOpen = false;
      void ws.close({ code, reason });
    });
    entry.drop = () => {
      entry.isOpen = false;
      void server.close();
      void ws.close({ code: 1011 });
    };
  });
  return control;
}

const chat = (page) => page.locator('[class*="GroupChat_messages__"]').first();

test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.name !== "chromium-1440") return;
  people = {
    organizer: await signInByApi(process.env.QA_ORGANIZER_EMAIL, process.env.QA_ORGANIZER_PASSWORD),
    member: await signInByApi(process.env.QA_MEMBER_EMAIL, process.env.QA_MEMBER_PASSWORD),
  };
  talkTrip = await createGroup("QA chat: talk");
  longTrip = await createGroup("QA chat: long");
  for (let index = 1; index <= 56; index += 1) {
    const text = index % 5 === 0 ? `Сообщение ${index}\nвторая строка\nтретья строка` : `Сообщение ${index}`;
    await say(index % 2 ? people.organizer : people.member, longTrip, text);
  }
});

test.afterAll(async () => {
  for (const tripId of [talkTrip, longTrip]) {
    if (tripId) await api(people.organizer, "DELETE", `/trips/${tripId}`).catch(() => undefined);
  }
});

test("a dropped connection brings the missed messages, edits and deletions back", async ({ page }) => {
  const edited = await say(people.member, talkTrip, "старый текст");
  const removed = await say(people.member, talkTrip, "это удалят");
  const sockets = await watchSockets(page);
  await enter(page, people.organizer, `/ru/dashboard/trip/${talkTrip}`);
  await expect(chat(page).getByText("это удалят", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => sockets.open().length).toBe(1);

  sockets.refuse = true;
  sockets.open()[0].drop();
  await say(people.member, talkTrip, "во время обрыва");
  await api(people.member, "PATCH", `/trips/${talkTrip}/messages/${edited.id}`, { text: "новый текст" });
  await api(people.member, "DELETE", `/trips/${talkTrip}/messages/${removed.id}`);
  sockets.refuse = false;

  await expect.poll(() => sockets.open().length, { timeout: 20_000 }).toBe(1);
  await expect(chat(page).getByText("во время обрыва", { exact: true })).toBeVisible();
  await expect(chat(page).getByText("новый текст", { exact: true })).toBeVisible();
  await expect(chat(page).getByText("это удалят", { exact: true })).toHaveCount(0);
});

test("an open chat reports a message as read once", async ({ page }) => {
  await say(people.member, talkTrip, "прочитай меня");
  const marks = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/messages/read")) marks.push(request.postDataJSON());
  });
  await enter(page, people.organizer, `/ru/dashboard/trip/${talkTrip}`);
  await expect(chat(page).getByText("прочитай меня", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => marks.length).toBe(1);
  await page.waitForTimeout(4_000);
  expect(marks).toHaveLength(1);
});

test("a long chat opens on its last message and keeps the way to older ones", async ({ page }) => {
  await enter(page, people.organizer, `/ru/dashboard/trip/${longTrip}`);
  await expect(chat(page).getByText("Сообщение 56", { exact: true })).toBeInViewport({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
  await expect(chat(page).getByText("Сообщение 56", { exact: true })).toBeInViewport();
  const fromEnd = () => chat(page).evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
  expect(await fromEnd()).toBeLessThan(4);

  // Another member's route change makes the page load the trip again.
  const reloaded = page.waitForResponse((response) => response.url().endsWith(`/trips/${longTrip}`) && response.request().method() === "GET");
  await api(people.member, "PATCH", `/trips/${longTrip}/route/selections`, { activityId: "qa", selected: true });
  await reloaded;
  await expect(page.getByRole("button", { name: "Загрузить ранние сообщения" })).toHaveCount(1);
});

test("switching groups keeps the connection live and leaves draft and location behind", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 53.9, longitude: 27.56 });
  const sockets = await watchSockets(page);
  await enter(page, people.organizer, "/ru/dashboard/groups");
  await expect.poll(() => sockets.open().length, { timeout: 30_000 }).toBe(1);
  const first = sockets.open()[0];
  const groups = { [talkTrip]: "QA chat: talk", [longTrip]: "QA chat: long" };
  const target = first.tripId === talkTrip ? longTrip : talkTrip;

  await page.getByRole("button", { name: "Поделиться локацией" }).click();
  await expect.poll(() => first.sent.some((message) => message.type === "location_share")).toBe(true);
  await page.locator("textarea").last().fill("черновик для первой");
  await page.getByText(groups[target], { exact: true }).first().click();

  await expect.poll(() => sockets.open().map((socket) => socket.tripId), { timeout: 5_000 }).toEqual([target]);
  await say(people.member, target, "живое после перехода");
  await expect(chat(page).getByText("живое после перехода", { exact: true })).toBeVisible({ timeout: 5_000 });
  await expect(page.locator("textarea").last()).toHaveValue("");
  await context.setGeolocation({ latitude: 54.1, longitude: 27.5 });
  await page.waitForTimeout(1_000);
  expect(sockets.sockets.filter((socket) => socket.tripId === target).flatMap((socket) => socket.sent.map((message) => message.type))).not.toContain("location_share");

  if (groups[first.tripId]) {
    await page.getByText(groups[first.tripId], { exact: true }).first().click();
    await expect(page.locator("textarea").last()).toHaveValue("черновик для первой");
  }
});

test("a lost answer to a sent message does not double it", async ({ page }) => {
  await enter(page, people.organizer, `/ru/dashboard/trip/${talkTrip}`);
  const input = page.locator("textarea").last();
  await expect(input).toBeVisible({ timeout: 30_000 });
  let lost = 0;
  await page.route(`**/trips/${talkTrip}/messages`, async (route) => {
    if (route.request().method() !== "POST" || lost > 0) return route.continue();
    lost += 1;
    await route.fetch();
    return route.abort("connectionreset");
  });
  await input.fill("только один раз");
  await input.press("Enter");
  await expect(input).toHaveValue("только один раз");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  const { items } = await api(people.member, "GET", `/trips/${talkTrip}/messages`);
  expect(items.filter((message) => message.text === "только один раз")).toHaveLength(1);
  await expect(chat(page).getByText("только один раз", { exact: true })).toHaveCount(1);
});

test("location sharing that failed is over for everyone", async ({ page }) => {
  await page.addInitScript(() => {
    // A receiver that loses its signal and finds it again when the test says so.
    const watches = new Map();
    let lastId = 0;
    const receiver = {
      watchPosition: (onPosition, onError) => {
        lastId += 1;
        watches.set(lastId, { onPosition, onError });
        return lastId;
      },
      clearWatch: (id) => watches.delete(id),
      getCurrentPosition: () => undefined,
    };
    Object.defineProperty(navigator, "geolocation", { configurable: true, get: () => receiver });
    window.qaWatches = () => watches.size;
    window.qaPosition = () => [...watches.values()].forEach((watch) => watch.onPosition({ coords: { latitude: 53.9, longitude: 27.56 } }));
    window.qaNoSignal = () => [...watches.values()].forEach((watch) => watch.onError({ code: 2 }));
  });
  const sockets = await watchSockets(page);
  await enter(page, people.organizer, `/ru/dashboard/trip/${talkTrip}`);
  await expect.poll(() => sockets.open().length, { timeout: 30_000 }).toBe(1);
  const socket = sockets.open()[0];
  const sentLocation = () => socket.sent.map((message) => message.type).filter((type) => type.startsWith("location_"));

  const share = page.getByRole("button", { name: "Поделиться локацией" });
  await share.click();
  await page.evaluate(() => window.qaPosition());
  await expect.poll(sentLocation).toEqual(["location_share"]);
  await page.evaluate(() => window.qaNoSignal());
  await expect(share).toBeVisible();
  expect(await page.evaluate(() => window.qaWatches())).toBe(0);
  await expect.poll(sentLocation).toEqual(["location_share", "location_off"]);

  await share.click();
  await page.evaluate(() => window.qaPosition());
  await expect.poll(sentLocation).toHaveLength(3);
  sockets.refuse = true;
  socket.drop();
  await page.getByRole("button", { name: "Остановить трансляцию локации" }).click();
  expect(await page.evaluate(() => window.qaWatches())).toBe(0);
  sockets.refuse = false;
  await expect.poll(() => sockets.open().length, { timeout: 20_000 }).toBe(1);
  expect(sockets.open()[0].sent.some((message) => message.type === "location_share")).toBe(false);
});

test("a mention joins the typed text and editing drops a started reply", async ({ page }) => {
  await say(people.member, talkTrip, "вопрос участника");
  await say(people.organizer, talkTrip, "мой ответ");
  await enter(page, people.organizer, `/ru/dashboard/trip/${talkTrip}`);
  const input = page.locator("textarea").last();
  await expect(chat(page).getByText("мой ответ", { exact: true })).toBeVisible({ timeout: 30_000 });
  await input.fill("Напиши, когда выезжаем");
  const mention = async () => {
    await page.getByRole("button", { name: "Участники чата" }).click();
    await page.locator('[class*="TripChatParticipantsPanel"]').getByRole("button", { name: people.member.name }).first().click();
    await page.getByRole("button", { name: "Написать", exact: false }).last().click();
  };
  await mention();
  await expect(input).toHaveValue(`Напиши, когда выезжаем @${people.member.name}, `);
  await input.fill("");
  await mention();
  await expect(input).toHaveValue(`@${people.member.name}, `);

  const row = (text) => page.locator('[class*="GroupChat_messageBlock__"]').filter({ hasText: text }).last();
  await row("вопрос участника").getByText("вопрос участника", { exact: true }).hover();
  await row("вопрос участника").getByRole("button", { name: "Ответить" }).click();
  const cancelReply = page.getByRole("button", { name: "Отменить ответ" });
  await expect(cancelReply).toBeVisible();
  await row("мой ответ").getByText("мой ответ", { exact: true }).hover();
  await row("мой ответ").getByRole("button", { name: "Редактировать" }).click();
  await expect(cancelReply).toHaveCount(0);
});

for (const [name, section] of [["chat", ""], ["route page", "/route"]]) {
  test(`the ${name} reconnects with a fresh token and does not give up`, async ({ page }) => {
    await page.addInitScript(() => {
      const now = Date.now.bind(Date);
      window.qaSkew = 0;
      Date.now = () => now() + window.qaSkew;
    });
    const sockets = await watchSockets(page);
    await enter(page, people.organizer, `/ru/dashboard/trip/${talkTrip}${section}`);
    await expect.poll(() => sockets.open().length, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.waitForLoadState("networkidle").catch(() => undefined);
    const wanted = sockets.open().length;

    // The access token lives for 15 minutes.
    await page.evaluate(() => { window.qaSkew = 20 * 60_000; });
    let refreshed = 0;
    page.on("request", (request) => { if (request.url().endsWith("/api/auth/session")) refreshed += 1; });
    const before = sockets.sockets.length;
    sockets.refuse = true;
    sockets.open().forEach((socket) => socket.drop());
    await expect.poll(() => sockets.sockets.length, { timeout: 20_000 }).toBeGreaterThan(before + 1);
    expect(refreshed).toBeGreaterThan(0);

    // Back on the page: the pause between the attempts, by now several seconds long, is cut short.
    sockets.refuse = false;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => sockets.open().length, { timeout: 1_500 }).toBe(wanted);
  });
}

test("a failed access check offers to repeat it instead of asking to pay", async ({ page }) => {
  let failing = true;
  await page.route("**/billing/access/**", (route) => (failing ? route.fulfill({ status: 503, json: { error: "down" } }) : route.continue()));
  await enter(page, people.organizer, `/ru/dashboard/trip/${talkTrip}`);
  const retry = page.getByRole("button", { name: "Повторить", exact: true });
  await expect(retry).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Требуется улучшение тарифа")).toHaveCount(0);
  failing = false;
  await retry.click();
  await expect(page.locator("textarea").last()).toBeVisible();
});

test("a refusal from before the payment is not shown again while the access is checked", async ({ page }) => {
  let answer = "refused";
  await page.route("**/billing/access/**", (route) => {
    if (answer === "refused") return route.fulfill({ json: { tier: "FREE", billingMode: "individual", isOrganizer: true } });
    if (answer === "down") return route.fulfill({ status: 503, json: { error: "down" } });
    return route.continue();
  });
  await enter(page, people.organizer, `/ru/dashboard/trip/${talkTrip}/route`);
  const open = (section) => page.locator(`nav a[href$="/dashboard/trip/${talkTrip}${section}"]`).first().click();
  const wall = page.getByText("Требуется улучшение тарифа");
  await open("");
  await expect(wall).toBeVisible({ timeout: 30_000 });
  await open("/route");
  await expect(wall).toHaveCount(0);

  answer = "down";
  await open("");
  const retry = page.getByRole("button", { name: "Повторить", exact: true });
  await expect(retry).toBeVisible();
  await expect(wall).toHaveCount(0);
  answer = "paid";
  // The page may ask again by itself, and then the button is gone before the click.
  await retry.click({ timeout: 5_000 }).catch(() => undefined);
  await expect(page.locator("textarea").last()).toBeVisible({ timeout: 30_000 });
});

test("the summary shows the saved route and the budget of its reader, not the defaults of the form", async ({ page }) => {
  const tripId = await createGroup("QA chat: summary");
  try {
    const summary = page.locator('[class*="TripSummarySystemCard_content__"]').first();
    const row = (label) => summary.locator("li").filter({ hasText: label });
    await enter(page, people.member, `/ru/dashboard/trip/${tripId}`);
    for (const label of ["Откуда", "Транспорт", "Цель поездки"]) {
      await expect(row(label)).toContainText("Пока не указано", { timeout: 30_000 });
    }
    await expect(row("Бюджет")).toHaveCount(0);

    for (const catalogLocationId of ["qa-poi-mir-culture", "qa-poi-naliboki-nature"]) {
      await api(people.organizer, "POST", `/trips/${tripId}/locations/selections`, { catalogLocationId });
    }
    await api(people.organizer, "PATCH", `/trips/${tripId}/budget`, { total_budget: 900, currency: "EUR", categories: [] });
    await api(people.member, "PATCH", `/trips/${tripId}/budget/personal`, { total_budget: 250, categories: [] });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(row("Маршрут")).toContainText("Мирский замок → Налибокская пуща", { timeout: 30_000 });
    await expect(row("Бюджет")).toContainText("~250 EUR");
  } finally {
    await api(people.organizer, "DELETE", `/trips/${tripId}`).catch(() => undefined);
  }
});
