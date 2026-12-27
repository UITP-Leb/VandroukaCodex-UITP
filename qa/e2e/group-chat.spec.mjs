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

const say = (person, tripId, text, replyTo) =>
  api(person, "POST", `/trips/${tripId}/messages`, { text, ...(replyTo ? { replyTo } : {}) });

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

test("older messages appear above the one that is read and a quote leads to its message", async ({ page }) => {
  const { items } = await api(people.member, "GET", `/trips/${longTrip}/messages?limit=50`);
  await say(people.member, longTrip, "ответ издалека", items.find((message) => message.text === "Сообщение 18").id);
  await enter(page, people.organizer, `/ru/dashboard/trip/${longTrip}`);
  const answer = chat(page).getByText("ответ издалека", { exact: true });
  await expect(answer).toBeInViewport({ timeout: 30_000 });
  await page.waitForTimeout(1_500);

  const quoted = chat(page).locator('[id^="message-"]').getByText("Сообщение 18", { exact: true });
  await chat(page).getByRole("button", { name: "Сообщение 18" }).click();
  await expect(quoted).toBeInViewport();
  await page.waitForTimeout(700);
  await expect(quoted).toBeInViewport();

  // The first messages are not on the page yet. What stands in the window stays there when they come.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(`**/trips/${longTrip}/messages?*cursor=*`, async (route) => {
    await held;
    await route.continue();
  });
  await chat(page).hover();
  const older = page.getByRole("button", { name: "Загрузка" });
  await expect(async () => {
    await page.mouse.wheel(0, -400);
    await expect(older).toBeInViewport({ timeout: 300 });
  }).toPass({ timeout: 20_000 });
  const read = chat(page).getByText("Сообщение 9", { exact: true });
  await page.waitForTimeout(500);
  const before = (await read.boundingBox()).y;
  release();
  await expect(older).toHaveCount(0);
  await page.waitForTimeout(700);
  expect(Math.abs((await read.boundingBox()).y - before)).toBeLessThan(4);

  // Rows of a long chat stand as far from each other as in a short one.
  const gaps = await chat(page).locator('[class*="GroupChat_messageBlock__"]').evaluateAll((rows) => {
    const boxes = rows.map((row) => row.getBoundingClientRect()).sort((a, b) => a.top - b.top);
    return boxes.slice(1).map((box, index) => Math.round(box.top - boxes[index].bottom));
  });
  expect(new Set(gaps)).toEqual(new Set([14]));
});

test("long options, quotes and addresses stay inside the chat on every width", async ({ page }) => {
  const tripId = await createGroup("QA chat: wide");
  try {
    const long = "Давайте встретимся у входа на вокзал ровно в девять утра, иначе опоздаем";
    const address = `https://maps.example/place/${"%D0%9C%D0%B8%D1%80".repeat(12)}/@53.45,26.47,17z`;
    const asked = await say(people.member, tripId, long);
    await say(people.organizer, tripId, "Хорошо, буду вовремя", asked.id);
    await say(people.member, tripId, `Вот место: ${address}. Смотри, @Анна`);
    await say(people.organizer, tripId, address);
    await say(people.member, tripId, "Да");
    await say(people.organizer, tripId, "Да");
    const options = ["Поехать на электричке через Барановичи с пересадкой", "Взять машину в аренду на все выходные сразу"];
    for (const person of [people.member, people.organizer]) {
      await api(person, "POST", `/trips/${tripId}/polls`, { question: "Как поедем?", options });
    }
    await enter(page, people.organizer, `/ru/dashboard/trip/${tripId}`);
    await expect(chat(page).getByText("Хорошо, буду вовремя", { exact: true })).toBeVisible({ timeout: 30_000 });
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(400);
      const outside = await chat(page).evaluate((node) => {
        const frame = node.getBoundingClientRect();
        const parts = node.querySelectorAll('[class*="GroupChat_bubble__"], [class*="GroupChat_messageActions__"], [class*="PollMessage_optionText"]');
        const cut = [...parts].filter((part) => {
          const box = part.getBoundingClientRect();
          return box.left < frame.left - 1 || box.right > frame.left + node.clientWidth + 1 || part.scrollWidth > part.clientWidth + 1;
        });
        return { wide: node.scrollWidth - node.clientWidth, cut: cut.map((part) => part.textContent) };
      });
      expect(outside, `width ${width}`).toEqual({ wide: 0, cut: [] });
      const short = await chat(page).getByText("Да", { exact: true }).evaluateAll((texts) => texts.map((text) => text.getClientRects().length));
      expect(short, `width ${width}`).toEqual([1, 1]);
    }
    await expect(chat(page).getByRole("link", { name: address })).toHaveCount(2);
    await expect(chat(page).locator('[class*="GroupChat_mention__"]')).toHaveText(["@Анна"]);
  } finally {
    await api(people.organizer, "DELETE", `/trips/${tripId}`);
  }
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

test("the groups page stands beside the menu and names the open trip", async ({ page }) => {
  const day = (shift) => new Date(Date.now() + shift * 86_400_000).toISOString().slice(0, 10);
  const tripId = await createGroup("QA chat: поездка с длинным названием");
  try {
    await api(people.organizer, "PATCH", `/trips/${tripId}`, { startDate: day(6), endDate: day(15) });
    await enter(page, people.organizer, `/ru/dashboard/groups?trip=${tripId}`);
    const header = page.locator('[class*="GroupMessenger_header__"]');
    await expect(header).toContainText(/остал(ось|ся) [567] (дней|день|дня)/, { timeout: 30_000 });
    const item = page.locator('[class*="GroupTripList_item__"]').filter({ hasText: "QA chat: поездка" });
    await expect(item).toContainText("2 участника");
    await expect(chat(page).getByText("Система", { exact: true })).toBeVisible();
    for (const width of [1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(400);
      const box = (locator) => locator.first().boundingBox();
      const menu = await box(page.locator("aside"));
      const list = await box(page.locator('[class*="GroupTripList_sidebar__"]'));
      const plan = await box(page.locator('[class*="GroupContextPanel_panel__"]'));
      const title = await box(header.locator('[class*="GroupMessenger_headerInfo__"]'));
      const search = await box(header.locator('[class*="GroupChat_searchBox__"]'));
      const columns = await box(page.locator('[class*="GroupMessenger_messenger__"]'));
      expect(list.x, `width ${width}`).toBeGreaterThanOrEqual(menu.x + menu.width - 1);
      expect(plan.x + plan.width, `width ${width}`).toBeLessThanOrEqual(width);
      const isOver = search.x < title.x + title.width && search.y < title.y + title.height;
      expect(isOver, `width ${width}`).toBe(false);
      expect(title.x + title.width, `width ${width}`).toBeLessThanOrEqual(columns.x + columns.width);
      expect(title.width, `width ${width}`).toBeGreaterThan(150);
    }

    // Three columns do not fit here: the chat keeps its room and the plan opens over it.
    const plan = page.locator('[class*="GroupContextPanel_panel__"]').filter({ visible: true });
    for (const width of [1030, 1100, 1279]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(400);
      expect((await chat(page).boundingBox()).width, `width ${width}`).toBeGreaterThan(400);
      await expect(plan, `width ${width}`).toHaveCount(0);
      await header.getByRole("button", { name: "План" }).click();
      await expect(plan, `width ${width}`).toHaveCount(1);
      await plan.getByRole("button", { name: "Закрыть" }).click();
      await expect(plan, `width ${width}`).toHaveCount(0);
    }

    // The button that deletes a trip does not lie on the avatars, which open the trip.
    await page.setViewportSize({ width: 820, height: 1100 });
    await page.getByRole("button", { name: "Сменить группу" }).click();
    const rows = page.getByRole("dialog").locator('[class*="GroupTripList_list__"] > li');
    await expect(rows.first()).toBeVisible();
    const covered = await rows.evaluateAll((items) => items.filter((row) =>
      [...row.querySelectorAll('[class*="itemAvatar"] > * > *')].some((avatar) => {
        const { left, bottom, width } = avatar.getBoundingClientRect();
        const target = document.elementFromPoint(left + width * 0.16, bottom - width * 0.16);
        return target?.closest('[class*="deleteBtn"]');
      })).length);
    expect(covered).toBe(0);
  } finally {
    await api(people.organizer, "DELETE", `/trips/${tripId}`);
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

test("a trip without the paid plan opens on its route also when the first redirect is lost", async ({ page }) => {
  await page.route("**/billing/access/**", (route) =>
    route.fulfill({ json: { tier: "FREE", billingMode: "individual", isOrganizer: true } }));
  await enter(page, people.organizer, "/ru/dashboard/trips");
  const card = page.getByText("QA chat: talk", { exact: true }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  // The router drops such a request now and then; here it always drops the first one.
  await page.evaluate(() => {
    const { router } = window.next;
    const replace = router.replace;
    window.lostRedirects = 0;
    router.replace = (href, options) => {
      if (window.lostRedirects === 0 && href.endsWith("/route")) window.lostRedirects += 1;
      else replace(href, options);
    };
  });
  await card.click();
  await expect(page).toHaveURL(new RegExp(`/ru/dashboard/trip/${talkTrip}/route$`), { timeout: 30_000 });
  expect(await page.evaluate(() => window.lostRedirects)).toBe(1);

  // The person who opens the chat right after it stays there.
  await page.locator(`nav a[href$="/dashboard/trip/${talkTrip}"]`).first().click();
  await expect(page.getByText("Требуется улучшение тарифа")).toBeVisible();
  await page.waitForTimeout(2_000);
  await expect(page).toHaveURL(new RegExp(`/ru/dashboard/trip/${talkTrip}$`));
});

test("a section chosen while a free trip opens is not replaced by its route on a slow connection", async ({ page }) => {
  await page.route("**/billing/access/**", (route) =>
    route.fulfill({ json: { tier: "FREE", billingMode: "individual", isOrganizer: true } }));
  await enter(page, people.organizer, "/ru/dashboard/trips");
  const card = page.getByText("QA chat: talk", { exact: true }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  // Prefetched pages stay fast, the pages themselves take longer than the pause before the repeat.
  let slow = false;
  await page.route(/_rsc=/, async (route) => {
    if (slow && !route.request().headers()["next-router-prefetch"]) await new Promise((done) => setTimeout(done, 2_500));
    await route.continue().catch(() => undefined);
  });
  await card.click();
  await page.waitForURL(new RegExp(`/ru/dashboard/trip/${talkTrip}`));
  slow = true;
  await page.waitForTimeout(600);
  await page.locator(`nav a[href$="/dashboard/trip/${talkTrip}/calendar"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`/ru/dashboard/trip/${talkTrip}/calendar$`), { timeout: 15_000 });
  await page.waitForTimeout(4_000);
  await expect(page).toHaveURL(new RegExp(`/ru/dashboard/trip/${talkTrip}/calendar$`));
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

  // The same on the page of the groups, which keeps a refusal of its own visit.
  answer = "refused";
  await page.goto(`/ru/dashboard/groups?trip=${talkTrip}`, { waitUntil: "domcontentloaded" });
  await expect(wall).toBeVisible({ timeout: 30_000 });
  await page.locator('a[href$="/dashboard/saved"]').first().click();
  await expect(wall).toHaveCount(0);
  answer = "down";
  await page.locator('a[href$="/dashboard/groups"]').first().click();
  await expect(retry).toBeVisible({ timeout: 30_000 });
  await expect(wall).toHaveCount(0);
  answer = "paid";
  await retry.click();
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

test("a chat opens on its last message when the trip summary gets its rows later", async ({ page }) => {
  const tripId = await createGroup("QA chat: late summary");
  try {
    for (const place of ["mir-culture", "naliboki-nature", "brest-entertainment", "minsk-food"]) {
      await api(people.organizer, "POST", `/trips/${tripId}/locations/selections`, { catalogLocationId: `qa-poi-${place}` });
    }
    for (const text of ["первое", "второе", "третье", "четвёртое", "последнее"]) await say(people.member, tripId, text);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.route(new RegExp(`/trips/${tripId}/(route|budget)$`), async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      await route.continue();
    });
    await enter(page, people.organizer, `/ru/dashboard/groups?trip=${tripId}`);
    await expect(chat(page).getByText("последнее", { exact: true })).toBeInViewport({ timeout: 30_000 });
    await expect(chat(page)).toContainText("Налибокская пуща", { timeout: 30_000 });
    await expect.poll(() => chat(page).evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(4);
  } finally {
    await api(people.organizer, "DELETE", `/trips/${tripId}`).catch(() => undefined);
  }
});
