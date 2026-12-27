import { test, expect } from "./support.mjs";

const email = process.env.QA_ORGANIZER_EMAIL;
const password = process.env.QA_ORGANIZER_PASSWORD;
const apiBase = process.env.QA_API_URL || "http://127.0.0.1:4100";

async function login(page) {
  await page.goto("/ru/auth", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Принять", exact: true }).click({ timeout: 2000 }).catch(() => {});
  await page.getByLabel("Электронная почта", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.waitForURL(/\/ru\/(dashboard|onboarding|register)/, { timeout: 15000 });
}

/** Opens a page as on a device that has not loaded the profile yet. */
async function openFresh(page, path) {
  await page.goto("/ru/dashboard/settings", { waitUntil: "load" });
  await page.evaluate(() => localStorage.removeItem("vandrouka-profile-v1"));
  await page.goto(path, { waitUntil: "domcontentloaded" });
}

async function apiSession(request) {
  const response = await request.post(`${apiBase}/api/auth/login`, { data: { email, password } });
  expect(response.status()).toBe(200);
  const headers = { Authorization: `Bearer ${(await response.json()).accessToken}` };
  return {
    profile: async () => (await request.get(`${apiBase}/api/profile`, { headers })).json(),
    patch: async (data) => expect((await request.patch(`${apiBase}/api/profile`, { headers, data })).status()).toBe(200),
  };
}

const isProfilePatch = (request) => request.method() === "PATCH" && /\/api\/profile$|\/remote-api\/profile$/.test(new URL(request.url()).pathname);

test.beforeEach(() => test.skip(!email || !password, "Disposable QA account required"));

test("profile and privacy forms show the stored values and save only what was changed", async ({ page, request }) => {
  const api = await apiSession(request);
  const before = await api.profile();
  await api.patch({
    profile: { homeCity: "Гродно", bio: "Люблю замки" },
    privacy: { profileVisibility: "Private", sharedTripsVisibility: "Private", friendDiscovery: false, analytics: false },
  });
  try {
    await login(page);
    await openFresh(page, "/ru/dashboard/profile/edit");
    await expect(page.getByLabel("Город проживания")).toHaveValue("Гродно");
    await page.getByLabel("О себе").fill("Новый текст");
    let [patch] = await Promise.all([page.waitForRequest(isProfilePatch), page.getByRole("button", { name: "Сохранить профиль" }).click()]);
    expect(patch.postDataJSON()).toEqual({ profile: { bio: "Новый текст" } });
    await expect(page.getByRole("status")).toBeVisible();

    await openFresh(page, "/ru/dashboard/profile/privacy");
    const [visibility, trips] = [page.locator("main select").nth(0), page.locator("main select").nth(1)];
    await expect(visibility).toHaveValue("Private");
    await expect(trips).toHaveValue("Private");
    await visibility.selectOption("Friends");
    [patch] = await Promise.all([page.waitForRequest(isProfilePatch), page.locator("form button[type=submit]").click()]);
    expect(patch.postDataJSON()).toEqual({ privacy: { profileVisibility: "Friends" } });
    await expect(page.getByRole("status")).toBeVisible();
    expect((await api.profile()).privacy).toMatchObject({ profileVisibility: "Friends", sharedTripsVisibility: "Private", friendDiscovery: false, analytics: false });
  } finally {
    await api.patch({ profile: { homeCity: before.profile.homeCity ?? "", bio: before.profile.bio ?? "" }, privacy: before.privacy });
  }
});

test("the profile form tells why a new address was not accepted", async ({ page }) => {
  await login(page);
  await page.goto("/ru/dashboard/profile/edit", { waitUntil: "domcontentloaded" });
  const refusal = "Почтовый сервис временно недоступен";
  await page.route(/\/remote-api\/profile$/, (route) => route.request().method() === "PATCH"
    ? route.fulfill({ status: 503, json: { error: refusal, code: "EMAIL_SEND_FAILED" } })
    : route.continue());
  await page.getByLabel("Электронная почта").fill("qa-next-address@example.test");
  await page.getByRole("button", { name: "Сохранить профиль" }).click();
  await expect(page.getByRole("status")).toHaveText(refusal);
});

test("the tariff page names no plan while the server does not answer", async ({ page }) => {
  await login(page);
  const isPlanRequest = /\/billing\/me$/;
  await page.route(isPlanRequest, (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }));
  await page.goto("/ru/dashboard/profile/billing", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Не удалось загрузить тариф")).toBeVisible();
  await expect(page.getByText("Текущий тариф")).toHaveCount(0);
  await page.unroute(isPlanRequest);
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByText("Текущий тариф")).toBeVisible();
});

test("a support request keeps its text until the server accepted it", async ({ page }) => {
  await login(page);
  await page.goto("/ru/dashboard/profile/support", { waitUntil: "domcontentloaded" });
  const message = page.locator("main textarea");
  const send = page.locator("form button[type=submit]");
  const tickets = page.locator('[class*="ticketItem"]');
  const text = "Не открывается карта поездки";
  await expect(message).toBeVisible();

  await page.route(/\/profile\/support$/, (route) => route.request().method() === "POST" ? route.fulfill({ status: 503, json: { error: "unavailable" } }) : route.continue());
  await message.fill(text);
  await send.click();
  await expect(page.getByRole("status")).toContainText("Не удалось отправить");
  await expect(message).toHaveValue(text);

  await page.unroute(/\/profile\/support$/);
  const before = await tickets.count();
  await send.click();
  await expect(message).toHaveValue("");
  await expect(tickets).toHaveCount(before + 1);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(tickets).toHaveCount(before + 1);
});

test("the security page leads to the profile form and to the password form", async ({ page }) => {
  await login(page);
  await page.goto("/ru/dashboard/profile/security", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Быстрое редактирование" }).click();
  await expect(page).toHaveURL(/\/ru\/dashboard\/profile\/edit$/);
  await page.goto("/ru/dashboard/profile/security", { waitUntil: "domcontentloaded" });
  await page.locator("main").getByRole("button", { name: "Пароль", exact: true }).click();
  await expect(page).toHaveURL(/\/ru\/dashboard\/settings$/);

  await page.getByRole("button", { name: "Изменить", exact: true }).last().click();
  const current = page.locator('input[autocomplete="current-password"]');
  await expect(current).toHaveAttribute("type", "password");
  const eye = page.getByRole("button", { name: "Показать пароль" }).first();
  // The form is still opening: hovering waits until the button stands in its place.
  await eye.hover();
  const box = await eye.boundingBox();
  // A click presses and releases at one point: the button must not move away in between.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 2);
  await page.mouse.down();
  await page.waitForTimeout(300);
  await page.mouse.up();
  await expect(current).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Скрыть пароль" }).click();
  await expect(current).toHaveAttribute("type", "password");
});

test("an account without a password gets a letter instead of the password form", async ({ page }) => {
  await login(page);
  await page.route(/\/remote-api\/profile$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, security: { ...body.security, hasPassword: false } } });
  });
  const asked = [];
  await page.route(/\/auth\/forgot-password$/, (route) => { asked.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }); });
  const loaded = page.waitForResponse(/\/remote-api\/profile$/);
  await page.goto("/ru/dashboard/settings", { waitUntil: "domcontentloaded" });
  await loaded;
  await page.getByRole("button", { name: "Изменить", exact: true }).last().click();
  await expect(page.getByText(/мы отправили ссылку/)).toBeVisible();
  await expect(page.locator('input[autocomplete="current-password"]')).toHaveCount(0);
  expect(asked).toEqual([{ email }]);
});

test("the profile header and its section menu stay in view while the page scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await login(page);
  await page.goto("/ru/dashboard/profile/billing", { waitUntil: "load" });
  const header = page.locator("header", { has: page.getByRole("img", { name: "BELTRIP" }) }).filter({ visible: true }).first();
  const menu = page.locator("nav", { has: page.getByRole("button", { name: "Безопасность" }) }).filter({ visible: true }).first();
  await expect(menu).toBeVisible();
  await page.mouse.move(800, 450);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(350);
  const box = (locator) => locator.evaluate((element) => { const { top, bottom } = element.getBoundingClientRect(); return { top, bottom }; });
  const [headerBox, menuBox] = [await box(header), await box(menu)];
  expect(headerBox.top).toBe(0);
  expect(menuBox.top).toBeGreaterThanOrEqual(headerBox.bottom);
  expect(menuBox.top).toBeLessThan(200);
});
