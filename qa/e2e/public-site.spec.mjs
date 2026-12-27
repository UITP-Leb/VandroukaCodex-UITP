import { test, expect } from "./support.mjs";

const apiBase = (process.env.QA_API_URL || "http://127.0.0.1:4100").replace(/\/$/, "");

test.beforeEach(({}, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("chromium"), "covered once in Chromium");
});

const signIn = async (page, email, password) => {
  await page.getByLabel("Электронная почта", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
};
const answerCookies = (page) =>
  page.addInitScript(() => localStorage.setItem("vandrouka.cookie-consent", "declined"));

test("a shared link shows a picture and names the site once", async ({ page, request }) => {
  for (const path of ["/ru", "/ru/events", "/ru/about", "/ru/tariffs", "/en/catalog"]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    expect(await page.title(), path).not.toMatch(/BELTRIP.*BELTRIP/);
    const image = new URL(await page.locator('meta[property="og:image"]').first().getAttribute("content"));
    expect(image.origin, path).not.toMatch(/localhost:3000/);
    const response = await request.get(image.pathname);
    expect(response.status(), `${path}: ${image.pathname}`).toBe(200);
    expect(response.headers()["content-type"]).toBe("image/png");
  }
});

test("the sitemap lists only pages that search engines may index", async ({ request }) => {
  test.setTimeout(90_000);
  const xml = await (await request.get("/sitemap.xml")).text();
  const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => new URL(url).pathname);
  const pages = paths.filter((path) => path.startsWith("/ru") && !/\/(article|event)\//.test(path));
  expect(pages).toContain("/ru/planner");
  for (const path of pages) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(await response.text(), path).not.toMatch(/<meta name="robots" content="[^"]*noindex/);
  }
});

test("an unknown address answers with not found", async ({ request }) => {
  expect((await request.get("/ru/no-such-page")).status()).toBe(404);
});

test("the legal pages give one address of the settings, as a link", async ({ page, request }) => {
  await answerCookies(page);
  const { settings } = await (await request.get("/api/cms/site-content?locale=ru")).json();
  for (const locale of ["ru", "be", "en", "zh"]) {
    for (const [path, address, links] of [["terms", settings.legalEmail, 1], ["privacy", settings.privacyEmail, 2]]) {
      await page.goto(`/${locale}/${path}`, { waitUntil: "domcontentloaded" });
      const mail = page.locator("main").locator(`a[href="mailto:${address}"]`);
      await expect(mail, `/${locale}/${path}`).toHaveCount(links);
      await expect(mail.first()).toHaveText(address);
      await expect(page.locator("main")).not.toContainText("vandrouka.by");
    }
  }
});

test("the title of an event is readable on its photo", async ({ page }) => {
  await answerCookies(page);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/ru/events", { waitUntil: "domcontentloaded" });
    const card = page.locator(".beltrip-event-cards a").first();
    await expect(card.locator("h3")).toBeVisible();
    const style = await card.evaluate((element) => ({
      backgroundImage: getComputedStyle(element.querySelector(".bg-gradient-to-t")).backgroundImage,
      paddingLeft: parseFloat(getComputedStyle(element.querySelector("h3").parentElement).paddingLeft),
    }));
    expect(style.backgroundImage, `dark backing at ${width}px`).toMatch(/gradient\(.*0\.9\)/);
    expect(style.paddingLeft, `distance to the edge at ${width}px`).toBeGreaterThanOrEqual(16);
  }
});

test("a long title of an event stays clear of the category and inside the card", async ({ page }) => {
  test.setTimeout(60_000);
  await answerCookies(page);
  const title = "Открытый конкурс молодых исполнителей на духовых и ударных инструментах памяти заслуженного работника культуры Республики Беларусь И. Янковского «Золотая труба»";
  for (const width of [320, 768, 1024, 1280, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/ru", "/ru/events"]) {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      const card = page.locator(".beltrip-event-cards a").first();
      await expect(card.locator("h3")).toBeAttached();
      const gap = await card.evaluate((element, text) => {
        const heading = element.querySelector("h3");
        heading.textContent = text;
        // The page takes the system font, and that of a test machine may be wider than any visitor's.
        heading.style.fontFamily = "Arial, 'Liberation Sans', sans-serif";
        const category = element.querySelector("span.rounded-full");
        return heading.getBoundingClientRect().top - category.getBoundingClientRect().bottom;
      }, title);
      expect(gap, `${path} at ${width}px`).toBeGreaterThanOrEqual(0);
    }
  }
});

test("the landing loads one hero video, or none for a visitor who avoids motion", async ({ page }) => {
  await answerCookies(page);
  const videos = [];
  page.on("request", (request) => { if (/\.webm|\.mp4/.test(request.url())) videos.push(new URL(request.url()).pathname); });
  await page.goto("/ru", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".beltrip-landing-hero video")).toBeVisible();
  await expect.poll(() => videos.length).toBeGreaterThan(0);
  await page.waitForTimeout(1_000);
  expect([...new Set(videos)]).toHaveLength(1);

  videos.length = 0;
  await page.emulateMedia({ reducedMotion: "reduce" });
  const settings = page.waitForResponse(/\/api\/cms\/site-content/);
  await page.reload({ waitUntil: "domcontentloaded" });
  await settings;
  await expect(page.locator(".beltrip-landing-hero img").first()).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(videos).toEqual([]);
});

test("a hero video may come from another host", async ({ page }) => {
  await answerCookies(page);
  await page.addInitScript(() => {
    window.__blocked = [];
    document.addEventListener("securitypolicyviolation", (event) => window.__blocked.push(event.effectiveDirective));
  });
  await page.route("**/api/cms/site-content?**", async (route) => {
    const response = await route.fetch();
    const content = await response.json();
    const video = "https://media.example.test/hero.webm";
    await route.fulfill({ response, json: { ...content, settings: { ...content.settings, heroSummerVideo: video, heroWinterVideo: video } } });
  });
  const requested = page.waitForRequest("https://media.example.test/hero.webm");
  await page.goto("/ru", { waitUntil: "domcontentloaded" });
  await requested;
  expect(await page.evaluate(() => window.__blocked)).not.toContain("media-src");
});

test("the landing asks about cookies as the other public pages do", async ({ page }) => {
  await page.goto("/ru", { waitUntil: "domcontentloaded" });
  const question = page.getByRole("dialog", { name: "Согласие на использование файлов cookie" });
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Принять", exact: true }).click();
  await expect(question).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("vandrouka.cookie-consent"))).toBe("accepted");
});

test("the tariffs and the payment page take their facts from the server", async ({ page, request }) => {
  await answerCookies(page);
  const { items } = await (await request.get(`${apiBase}/api/billing/plans`)).json();
  const monthly = Object.fromEntries(items.filter((plan) => plan.period === "monthly").map((plan) => [plan.tier, plan.amount]));

  await page.goto("/ru/payment-info", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(`Платный: ${monthly.PAID} BYN/месяц`)).toBeVisible();
  await expect(page.getByText(`Сопровождение: ${monthly.ESCORT} BYN/месяц`)).toBeVisible();

  await page.route("**/api/cms/pages/tariffs?**", (route) => route.fulfill({
    json: { page: { id: 1, slug: "tariffs", title: "", blocks: [{ id: 1, page_slug: "tariffs", kind: "faq", title: "Вопрос редактора" }] } },
  }));
  await page.goto("/ru/tariffs", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Вопрос редактора")).toBeVisible();
  await expect(page.getByText("Push-уведомления")).toHaveCount(0);
  const invites = page.getByRole("row", { name: /Приглашения участников/ }).getByRole("cell").nth(1);
  await expect(invites.locator("svg")).toHaveCount(1);
});

test("a block added in the CMS stands below the text of a page and does not replace it", async ({ page }) => {
  test.setTimeout(120_000);
  await answerCookies(page);
  const body = { root: { type: "root", children: [{ type: "paragraph", children: [{ type: "text", text: "Текст редактора" }] }] } };
  let content = {};
  await page.route("**/api/cms/pages/*?**", (route) => route.fulfill({
    json: { page: { id: 1, title: "", blocks: [{ id: 1, kind: "callout", title: "Блок редактора" }], ...content } },
  }));
  const top = async (locator) => (await locator.boundingBox()).y;
  const block = page.getByRole("heading", { name: "Блок редактора" });
  for (const [path, heading] of [["privacy", "6. Ваши права"], ["terms", "9. Контакты"], ["about", "Технологии"]]) {
    await page.goto(`/ru/${path}`, { waitUntil: "domcontentloaded" });
    await expect(block, path).toBeVisible();
    expect(await top(page.getByRole("heading", { name: heading })), path).toBeLessThan(await top(block));
  }
  content = { body };
  for (const path of ["privacy", "terms", "about", "payment-info", "contacts", "cooperation", "faq", "tariffs"]) {
    await page.goto(`/ru/${path}`, { waitUntil: "domcontentloaded" });
    await expect(block, path).toBeVisible();
    expect(await top(page.getByText("Текст редактора")), path).toBeLessThan(await top(block));
  }
});

test("the public forms hold back a text that the server would refuse", async ({ page }) => {
  await answerCookies(page);
  let sent = 0;
  page.on("request", (request) => { if (request.method() === "POST" && /\/api\/(contact|partner-requests)/.test(request.url())) sent += 1; });

  await page.goto("/ru/contacts", { waitUntil: "domcontentloaded" });
  await page.locator("#contact-name").fill("Анна");
  await page.locator("#contact-email").fill("anna@example.test");
  await page.locator("#contact-subject").fill("Вопрос");
  await page.locator("#contact-message").pressSequentially("Перезвон");
  await page.locator("form button[type=submit]").click();
  expect(await page.locator("#contact-message").evaluate((field) => field.validity.tooShort)).toBe(true);
  expect(sent).toBe(0);
});

test("a signed-in visitor goes from the public pages to the account", async ({ page }) => {
  test.setTimeout(60_000);
  await answerCookies(page);
  await page.goto("/ru/tariffs", { waitUntil: "domcontentloaded" });
  const choose = page.getByRole("link", { name: "Выбрать тариф" }).first();
  await expect(choose).toHaveAttribute("href", /\/ru\/auth\?redirect=/);

  await page.goto("/ru/auth", { waitUntil: "domcontentloaded" });
  await signIn(page, process.env.QA_ORGANIZER_EMAIL, process.env.QA_ORGANIZER_PASSWORD);
  await page.waitForURL(/\/ru\/dashboard/, { timeout: 15_000 });

  await page.goto("/ru", { waitUntil: "domcontentloaded" });
  await expect(page.locator("header a").filter({ hasText: "Личный кабинет" })).toHaveAttribute("href", /\/ru\/dashboard$/);

  await page.goto("/ru/tariffs", { waitUntil: "domcontentloaded" });
  await expect(choose).toHaveAttribute("href", "/ru/dashboard/profile/billing?plan=PAID");
  await choose.click();
  await expect(page).toHaveURL(/\/ru\/dashboard\/profile\/billing/);
});
