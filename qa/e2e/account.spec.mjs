import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test, expect } from "./support.mjs";

const { Client } = createRequire(new URL("../../server/package.json", import.meta.url))("pg");
const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");
const PASSWORD = "Qa!Account-12345";
const CODE = "246810";

test.beforeEach(({}, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
});

async function sql(text, params) {
  const client = new Client({ connectionString: process.env.QA_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, params)).rows;
  } finally {
    await client.end();
  }
}

/** The captured letters hold no code, so the newest one is given a known code. */
async function knownCode(email) {
  const hash = createHmac("sha256", process.env.EMAIL_VERIFICATION_SECRET).update(`${email}:${CODE}`).digest("hex");
  await sql(
    `UPDATE email_verification_challenges SET code_hash = $1
     WHERE id = (SELECT c.id FROM email_verification_challenges c JOIN users u ON u.id = c.user_id
                 WHERE u.email = $2 ORDER BY c.created_at DESC LIMIT 1)`,
    [hash, email],
  );
  return CODE;
}

const newAddress = () => `qa-account-${randomUUID().slice(0, 8)}@example.test`;
const removeAccount = (email) => sql("DELETE FROM users WHERE email = $1", [email]);

async function dismissCookieConsent(page) {
  await page.getByRole("button", { name: "Принять", exact: true }).click({ timeout: 3_000 }).catch(() => {});
}

async function signIn(page, email, password) {
  await page.getByLabel("Электронная почта", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
}

test("a new account goes from registration through its profile to the page it came for", async ({ page }) => {
  test.setTimeout(120_000);
  const email = newAddress();
  try {
    await page.goto(`/ru/register?redirect=${encodeURIComponent("/ru/dashboard/friends")}`, { waitUntil: "domcontentloaded" });
    await dismissCookieConsent(page);
    await page.getByLabel("Электронная почта", { exact: true }).fill(email);
    await page.getByLabel("Пароль", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Подтвердите пароль", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Создать аккаунт и продолжить", exact: true }).click();
    const codeField = page.getByLabel("Код подтверждения", { exact: true });
    await expect(codeField).toBeVisible();
    await codeField.fill(await knownCode(email));
    await page.getByRole("button", { name: "Подтвердить email", exact: true }).click();

    // Leaving in the middle is not a dead end: the cabinet leads back to the same step.
    const city = page.getByLabel("Город", { exact: true });
    await expect(city).toBeVisible();
    await page.goto("/ru/dashboard/trips", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/ru\/register\?redirect=%2Fru%2Fdashboard%2Ftrips$/);
    await page.goto(`/ru/register?redirect=${encodeURIComponent("/ru/dashboard/friends")}`, { waitUntil: "domcontentloaded" });

    await city.fill("Минск");
    // The profile is loaded again after a new picture: what was typed so far stays.
    const picture = "/beltrip-logo.png";
    await page.route(/\/uploads\/avatar$/, (route) => route.fulfill({ json: { avatar: picture, url: picture } }));
    const loadedAgain = page.waitForResponse((response) => response.request().method() === "GET" && /\/remote-api\/profile$/.test(response.url()));
    await page.locator('input[type="file"]').setInputFiles({ name: "me.png", mimeType: "image/png", buffer: Buffer.from("picture") });
    await loadedAgain;
    await page.waitForTimeout(300);
    await expect(city).toHaveValue("Минск");
    const next = page.getByRole("button", { name: "Далее", exact: true });
    // A new name loads the profile once more, now with all its fields: the last steps stay, and so do the choices in them.
    await page.getByLabel("Имя", { exact: true }).fill("Анна");
    const loadedComplete = page.waitForResponse((response) => response.request().method() === "GET" && /\/remote-api\/profile$/.test(response.url()));
    await next.click();
    const privacyStep = page.getByRole("heading", { name: "Уведомления и приватность" });
    await expect(privacyStep).toBeVisible();
    await page.getByRole("combobox", { name: "Видимость профиля" }).selectOption("Private");
    await loadedComplete;
    await page.waitForTimeout(500);
    await expect(privacyStep).toBeVisible();
    await next.click();
    await page.getByRole("button", { name: "На панель", exact: true }).click();
    await expect(page).toHaveURL(/\/ru\/dashboard\/friends$/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "Друзья" }).first()).toBeVisible();
    expect(await sql("SELECT name, privacy_json ->> 'profileVisibility' AS visibility FROM users WHERE email = $1", [email]))
      .toEqual([{ name: "Анна", visibility: "Private" }]);
  } finally {
    await removeAccount(email);
  }
});

test("the link of a registration letter confirms the address in every language", async ({ page, request }) => {
  test.setTimeout(120_000);
  for (const [locale, title] of [["ru", "Email подтверждён!"], ["zh", "邮箱已验证！"]]) {
    const email = newAddress();
    try {
      const created = await request.post(`${apiBase}/api/auth/register`, { data: { email, password: PASSWORD, name: "QA Link" } });
      expect(created.status()).toBe(201);
      const [{ token }] = await sql(
        "SELECT c.token FROM email_verification_challenges c JOIN users u ON u.id = c.user_id WHERE u.email = $1",
        [email],
      );
      const answers = [];
      page.on("response", (response) => {
        if (response.url().includes(`token=${token}`) && response.url().includes("/api/auth/verify-email")) answers.push(response.status());
      });
      await page.goto(`/${locale}/verify-email?token=${token}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      await page.waitForTimeout(500);
      expect(answers).toEqual([200]);
    } finally {
      await removeAccount(email);
    }
  }
});

// The refresh token behind the session works once, and a late second answer would replace the cookies of a new sign-in.
test("a page asks for the session once", async ({ page }) => {
  let requests = 0;
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().endsWith("/api/auth/session")) requests += 1;
  });
  await page.goto("/ru/auth", { waitUntil: "domcontentloaded" });
  await expect(page.getByLabel("Пароль", { exact: true })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(requests).toBeLessThanOrEqual(1);

  await dismissCookieConsent(page);
  await signIn(page, process.env.QA_MEMBER_EMAIL, process.env.QA_MEMBER_PASSWORD);
  await expect(page).toHaveURL(/\/ru\/dashboard\/trips$/, { timeout: 20_000 });
  await page.goto("/ru/dashboard/settings", { waitUntil: "load" });
  await page.waitForTimeout(1_000);
  requests = 0;
  await page.getByRole("button", { name: "Выйти", exact: true }).last().click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Выйти" }).click();
  await expect(page.getByLabel("Пароль", { exact: true })).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(requests).toBeLessThanOrEqual(1);
});

// The development server signs every visitor in as a guest, so this one needs the production build.
test("a friend link opened without a session survives the sign-in", async ({ page, request }) => {
  const login = await request.post(`${apiBase}/api/auth/login`, {
    data: { email: process.env.QA_ORGANIZER_EMAIL, password: process.env.QA_ORGANIZER_PASSWORD },
  });
  const { accessToken, user } = await login.json();
  const invite = await request.post(`${apiBase}/api/friends/invites`, { headers: { Authorization: `Bearer ${accessToken}` }, data: {} });
  expect(invite.ok()).toBe(true);
  const { search } = new URL((await invite.json()).url);

  await page.goto(`/ru/dashboard/friends${search}`, { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(new RegExp(`/ru/auth\\?redirect=${encodeURIComponent(`/ru/dashboard/friends${search}`)}$`));
  await dismissCookieConsent(page);
  await signIn(page, process.env.QA_OUTSIDER_EMAIL, process.env.QA_OUTSIDER_PASSWORD);
  await expect(page).toHaveURL(new RegExp(`/ru/dashboard/friends\\${search}$`), { timeout: 20_000 });
  await expect(page.getByText(user.name).first()).toBeVisible();
});

test("another person's session in the browser does not answer for an unconfirmed address", async ({ page, request }) => {
  const email = newAddress();
  try {
    await request.post(`${apiBase}/api/auth/register`, { data: { email, password: PASSWORD, name: "QA Second" } });
    await page.goto("/ru/auth", { waitUntil: "domcontentloaded" });
    await dismissCookieConsent(page);
    await signIn(page, process.env.QA_ORGANIZER_EMAIL, process.env.QA_ORGANIZER_PASSWORD);
    await expect(page).toHaveURL(/\/ru\/dashboard\/trips$/, { timeout: 20_000 });
    await page.goto("/ru/auth", { waitUntil: "domcontentloaded" });
    await signIn(page, email, PASSWORD);
    await expect(page.getByLabel("Код подтверждения", { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/ru\/auth$/);
  } finally {
    await removeAccount(email);
  }
});

test("a deleted account leaves the browser: its data and its name in the list of accounts", async ({ page, request }) => {
  const email = newAddress();
  try {
    await request.post(`${apiBase}/api/auth/register`, { data: { email, password: PASSWORD, name: "QA Leaving" } });
    await sql("UPDATE users SET is_verified = true, profile_complete = true WHERE email = $1", [email]);
    await page.goto("/ru/auth", { waitUntil: "domcontentloaded" });
    await dismissCookieConsent(page);
    await signIn(page, email, PASSWORD);
    await expect(page).toHaveURL(/\/ru\/dashboard\/trips$/, { timeout: 20_000 });
    await page.goto("/ru/dashboard/profile/danger", { waitUntil: "domcontentloaded" });
    await page.getByPlaceholder("УДАЛИТЬ").fill("УДАЛИТЬ");
    const refused = [];
    page.on("response", (response) => {
      if (response.status() >= 400 && response.url().includes("/remote-api/")) refused.push(response.url());
    });
    await page.getByRole("button", { name: "Удалить аккаунт" }).click();
    await expect(page).toHaveURL(/\/ru$/, { timeout: 20_000 });
    expect(await sql("SELECT id FROM users WHERE email = $1", [email])).toEqual([]);
    expect(refused).toEqual([]);
    const kept = await page.evaluate((address) => Object.keys(localStorage).filter((key) => localStorage.getItem(key).includes(address)), email);
    expect(kept).toEqual([]);
  } finally {
    await removeAccount(email);
  }
});

test("a swipe over the sign-in form scrolls to the end of the page", async ({ browser }) => {
  for (const viewport of [{ width: 360, height: 640 }, { width: 844, height: 390 }]) {
    const context = await browser.newContext({ viewport, locale: "ru-RU", hasTouch: true, isMobile: true, baseURL: test.info().project.use.baseURL });
    try {
      const page = await context.newPage();
      await page.goto("/ru/auth", { waitUntil: "domcontentloaded" });
      await dismissCookieConsent(page);
      const form = await page.getByRole("heading", { name: "Вход в аккаунт" }).boundingBox();
      const cdp = await context.newCDPSession(page);
      const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: y === undefined ? [] : [{ x: Math.round(form.x + form.width / 2), y: Math.round(viewport.height * y) }],
      });
      for (let swipe = 0; swipe < 4; swipe += 1) {
        await touch("touchStart", 0.8);
        for (let step = 1; step <= 12; step += 1) {
          await touch("touchMove", 0.8 - 0.05 * step);
          await page.waitForTimeout(16);
        }
        await touch("touchEnd");
        await page.waitForTimeout(300);
      }
      await expect(page.getByRole("link", { name: "Регистрация", exact: true })).toBeInViewport();
    } finally {
      await context.close();
    }
  }
});
