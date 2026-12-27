import { randomUUID } from "node:crypto";
import { test, expect } from "./support.mjs";

const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");

async function login(page) {
  await page.goto("/ru/auth?redirect=%2Fru%2Fonboarding", { waitUntil: "domcontentloaded" });
  await dismissCookieConsent(page);
  await page.getByLabel("Электронная почта", { exact: true }).fill(process.env.QA_ORGANIZER_B_EMAIL);
  await page.getByLabel("Пароль", { exact: true }).fill(process.env.QA_ORGANIZER_B_PASSWORD);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/ru\/(?:register|onboarding)(?:\?|$)/);
  await page.goto("/ru/onboarding", { waitUntil: "domcontentloaded" });
  await dismissCookieConsent(page);
}

async function dismissCookieConsent(page) {
  await page.getByRole("button", { name: "Принять", exact: true }).click({ timeout: 3_000 }).catch(() => {});
}

test("member-safe onboarding completion persists the trip and opens its workspace", async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  expect(process.env.QA_ORGANIZER_B_EMAIL).toBeTruthy();
  expect(process.env.QA_ORGANIZER_B_PASSWORD).toBeTruthy();

  const apiLogin = await request.post(`${apiBase}/api/auth/login`, {
    data: { email: process.env.QA_ORGANIZER_B_EMAIL, password: process.env.QA_ORGANIZER_B_PASSWORD },
  });
  expect(apiLogin.status()).toBe(200);
  const { accessToken } = await apiLogin.json();
  let createdTripId = null;

  try {
    await login(page);
    await expect(page.getByRole("heading", { name: "С кем вы путешествуете?" })).toBeVisible();
    await page.getByRole("button", { name: "Соло-поездка", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Хотите, чтобы поездка планировалась с учётом бюджета?" })).toBeVisible();
    await page.getByRole("button", { name: "Далее", exact: true }).click();
    await page.getByRole("button", { name: "Продолжить", exact: true }).click();
    await page.getByRole("button", { name: "Продолжить", exact: true }).click();

    let availableDates = page.locator("button[data-date]:not([disabled])");
    let availableCount = await availableDates.count();
    if (availableCount < 2) {
      await page.getByRole("button", { name: "Следующий месяц", exact: true }).click();
      availableDates = page.locator("button[data-date]:not([disabled])");
      availableCount = await availableDates.count();
    }
    expect(availableCount).toBeGreaterThanOrEqual(2);
    await availableDates.nth(0).click();
    await availableDates.nth(Math.min(3, availableCount - 1)).click();

    await page.getByRole("button", { name: "Продолжить", exact: true }).click();
    await page.getByRole("button", { name: "Продолжить", exact: true }).click();
    await page.getByRole("button", { name: "Следующий шаг", exact: true }).click();
    const openPlanner = page.getByRole("button", { name: "Перейти в планировщик", exact: true });
    await expect(openPlanner).toBeVisible({ timeout: 10_000 });
    await openPlanner.click();

    // The free plan has no group chat, so the new trip opens on its route.
    await expect(page).toHaveURL(/\/ru\/dashboard\/trip\/[^/?#]+\/route$/, { timeout: 30_000 });
    await expect(page.getByText("Ошибка сервера. Попробуйте позже или перезапустите backend.", { exact: true })).toHaveCount(0);
    createdTripId = new URL(page.url()).pathname.split("/").filter(Boolean).at(-2);
    expect(createdTripId).toBeTruthy();

    const creation = await request.get(`${apiBase}/api/trips/${createdTripId}/creation`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(creation.status()).toBe(200);
    expect((await creation.json()).onboardingCompleted).toBe(true);

    // The chat explains the plan instead of sending requests that can only be refused.
    const refused = [];
    page.on("response", (response) => { if (response.status() === 402) refused.push(response.url()); });
    const planText = page.getByText("Оплатите подписку, чтобы пользоваться групповым чатом в этой поездке.", { exact: true });
    await page.getByRole("link", { name: "Чат", exact: true }).click();
    await expect(planText).toBeVisible();
    await page.goto("/ru/dashboard/groups", { waitUntil: "domcontentloaded" });
    await expect(planText).toBeVisible({ timeout: 20_000 });
    // The questions to Alesya go through the chat: without it the button says why nothing happens.
    await page.getByRole("button", { name: "Оптимизировать маршрут", exact: true }).first().click();
    await expect(page.getByText("Алеся доступна на платном тарифе.", { exact: true })).toBeVisible();
    expect(refused).toEqual([]);
  } finally {
    if (createdTripId) {
      await request.delete(`${apiBase}/api/trips/${createdTripId}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    }
  }
});

test("a link to a trip that does not exist says so and creates nothing", async ({ page, request }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  const tripId = randomUUID();
  await login(page);
  await page.goto(`/ru/dashboard/trip/${tripId}/budget`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Поездка не найдена", { exact: true })).toBeVisible({ timeout: 20_000 });

  const apiLogin = await request.post(`${apiBase}/api/auth/login`, {
    data: { email: process.env.QA_ORGANIZER_B_EMAIL, password: process.env.QA_ORGANIZER_B_PASSWORD },
  });
  const { accessToken } = await apiLogin.json();
  const trip = await request.get(`${apiBase}/api/trips/${tripId}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  expect(trip.status()).toBe(404);

  await page.getByRole("button", { name: "Все поездки", exact: true }).click();
  await expect(page).toHaveURL(/\/ru\/dashboard\/trips$/);
});

test("invite preview exposes only the group summary and executable actions", async ({ page, request }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  const login = await request.post(`${apiBase}/api/auth/login`, {
    data: { email: process.env.QA_ORGANIZER_EMAIL, password: process.env.QA_ORGANIZER_PASSWORD },
  });
  expect(login.status()).toBe(200);
  const { accessToken } = await login.json();
  const headers = { Authorization: `Bearer ${accessToken}` };
  let tripId = null;
  let inviteId = null;

  try {
    const created = await request.post(`${apiBase}/api/trips`, {
      headers,
      data: { name: `QA Invite Preview ${Date.now()}`, description: "must stay private" },
    });
    expect(created.status()).toBe(200);
    tripId = (await created.json()).id;
    const dated = await request.patch(`${apiBase}/api/trips/${tripId}`, { headers, data: { startDate: "2031-02-10", endDate: "2031-02-14" } });
    expect(dated.status()).toBe(200);

    const invited = await request.post(`${apiBase}/api/trips/${tripId}/invite-link`, { headers, data: {} });
    expect(invited.status()).toBe(201);
    const invite = await invited.json();
    inviteId = invite.id;
    const target = new URL(invite.url);
    await page.goto(`/ru${target.pathname}${target.search}`, { waitUntil: "domcontentloaded" });
    await dismissCookieConsent(page);

    await expect(page.getByRole("heading", { name: "Приглашение в поездку" })).toBeVisible();
    await expect(page.getByText(/QA Invite Preview/)).toBeVisible();
    await expect(page.getByText("10 февраля 2031 — 14 февраля 2031")).toBeVisible();
    await expect(page.getByText("must stay private", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Принять приглашение", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Отклонить", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Принять приглашение", exact: true }).click();
    await expect(page).toHaveURL(/\/ru\/auth\?redirect=.*%2Fru%2Fjoin%3Ftoken%3D/);
  } finally {
    if (inviteId && tripId) {
      await request.post(`${apiBase}/api/trips/${tripId}/invites/${inviteId}/revoke`, { headers, data: {} });
    }
    if (tripId) await request.delete(`${apiBase}/api/trips/${tripId}`, { headers });
  }
});

async function signInByApi(request, role) {
  const response = await request.post(`${apiBase}/api/auth/login`, {
    data: { email: process.env[`QA_${role}_EMAIL`], password: process.env[`QA_${role}_PASSWORD`] },
  });
  expect(response.status()).toBe(200);
  const headers = { Authorization: `Bearer ${(await response.json()).accessToken}` };
  return async (method, path, data) => {
    const answer = await request.fetch(`${apiBase}/api${path}`, { method, headers, data });
    expect(answer.ok(), `${method} ${path}: ${answer.status()}`).toBe(true);
    return answer.status() === 204 ? null : answer.json();
  };
}

test("an accepted invitation leads back into the trip and a withdrawn one says so", async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  const organizer = await signInByApi(request, "ORGANIZER_B");
  const friend = await signInByApi(request, "OUTSIDER");
  const { id: tripId } = await organizer("POST", "/trips", { name: "QA accepted invitation" });
  try {
    await organizer("PATCH", `/trips/${tripId}/creation`, { onboardingCompleted: true, tripType: "friends" });
    const openLink = async () => {
      const { id, url } = await organizer("POST", `/trips/${tripId}/invite-link`, {});
      const { pathname, search, searchParams } = new URL(url);
      return { id, address: `/ru${pathname}${search}`, token: searchParams.get("token") };
    };
    const accepted = await openLink();
    await friend("POST", `/trips/invites/${accepted.token}/accept`, {});

    await page.goto(accepted.address, { waitUntil: "domcontentloaded" });
    await dismissCookieConsent(page);
    await expect(page.getByText("Приглашение уже принято. Если его приняли вы, войдите, чтобы открыть поездку.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page.getByLabel("Электронная почта", { exact: true }).fill(process.env.QA_OUTSIDER_EMAIL);
    await page.getByLabel("Пароль", { exact: true }).fill(process.env.QA_OUTSIDER_PASSWORD);
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/ru/dashboard/trip/${tripId}`), { timeout: 30_000 });

    const withdrawn = await openLink();
    expect(withdrawn.id).not.toBe(accepted.id);
    await organizer("POST", `/trips/${tripId}/invites/${withdrawn.id}/revoke`, {});
    await page.goto(withdrawn.address, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/^Приглашение недействительно: /)).toBeVisible();
  } finally {
    await organizer("DELETE", `/trips/${tripId}`);
  }
});

test("the QR code fits its frame on a phone and stays dark on white in the dark theme", async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
  const organizer = await signInByApi(request, "ORGANIZER_B");
  const { id: tripId } = await organizer("POST", "/trips", { name: "QA route code" });
  try {
    await organizer("PATCH", `/trips/${tripId}/creation`, { onboardingCompleted: true, tripType: "solo" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => localStorage.setItem("vandrouka.theme", "dark"));
    await login(page);
    await page.goto(`/ru/dashboard/trip/${tripId}/settings`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "QR-код маршрута", exact: true }).click({ timeout: 30_000 });
    const canvas = page.locator("canvas").last();
    await expect(canvas).toHaveCSS("opacity", "1", { timeout: 15_000 });
    const drawn = await canvas.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const frame = element.parentElement.getBoundingClientRect();
      const pixels = element.getContext("2d").getImageData(0, 0, element.width, element.height).data;
      const colours = new Set();
      for (let i = 0; i < pixels.length; i += 4) colours.add(pixels.slice(i, i + 3).join());
      return {
        inFrame: box.left >= frame.left && box.top >= frame.top && box.right <= frame.right && box.bottom <= frame.bottom,
        isSquare: Math.abs(box.width - box.height) < 2,
        corner: pixels.slice(0, 3).join(),
        colours: [...colours].sort(),
      };
    });
    expect(drawn).toEqual({ inFrame: true, isSquare: true, corner: "255,255,255", colours: ["23,23,23", "255,255,255"] });
  } finally {
    await organizer("DELETE", `/trips/${tripId}`);
  }
});
