import { test, expect } from "./support.mjs";

const email = process.env.QA_ORGANIZER_EMAIL;
const password = process.env.QA_ORGANIZER_PASSWORD;

async function login(page) {
  await page.goto("/ru/auth", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Принять", exact: true }).click({ timeout: 2000 }).catch(() => {});
  await page.getByLabel("Электронная почта", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.waitForURL(/\/ru\/(dashboard|onboarding|register)/, { timeout: 15000 });
}

test("the dashboard shows the news as the administrators left them", async ({ page }) => {
  test.skip(!email || !password, "Disposable QA account required");
  await login(page);
  const row = (id, title, body) => ({ id, tag: "Афиша", title, desc: body[0], image: "/dipriz.webp", body });
  const stored = [row("own-news", "Новость администратора", ["Первый абзац", "Второй абзац"]), row("with-kids", "Правка заголовка", ["Кратко"])];
  let failing = false;
  await page.route(/\/news$/, (route) => {
    if (route.request().resourceType() !== "fetch") return route.fallback();
    return failing ? route.abort() : route.fulfill({ json: stored });
  });

  await page.goto("/ru/dashboard/news", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Правка заголовка")).toBeVisible();
  await expect(page.getByText("ТОП-10 лучших санаториев", { exact: false })).toHaveCount(0);
  await page.getByText("Новость администратора").click();
  await expect(page).toHaveURL(/\/news\/own-news$/);
  await expect(page.getByText("Второй абзац")).toBeVisible();

  failing = true;
  await page.goto("/ru/dashboard/news", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("ТОП-10 лучших санаториев", { exact: false }).first()).toBeVisible();
});

test("the photo of every news card touches the top of the card", async ({ page }) => {
  test.skip(!email || !password, "Disposable QA account required");
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  const row = (id, title, desc) => ({ id, tag: "Афиша", title, desc, image: "/dipriz.webp", body: [desc] });
  const stored = [row("lead", "Главная новость", "Кратко"), row("long", "Длинная новость", "Много слов ".repeat(30)), row("short", "Короткая новость", "Кратко")];
  await page.route(/\/news$/, (route) => (route.request().resourceType() === "fetch" ? route.fulfill({ json: stored }) : route.fallback()));

  await page.goto("/ru/dashboard/news", { waitUntil: "domcontentloaded" });
  for (const name of [/Длинная новость/, /Короткая новость/]) {
    const card = page.getByRole("button", { name });
    await expect(card).toBeVisible();
    expect(await card.evaluate((element) => Math.round(element.firstElementChild.getBoundingClientRect().top - element.getBoundingClientRect().top)), String(name)).toBeLessThanOrEqual(1);
  }
});
