import { test, expect } from "./support.mjs";

const email = process.env.QA_ADMIN_EMAIL;
const password = process.env.QA_ADMIN_PASSWORD;

test.beforeEach(async ({ page }) => {
  test.skip(!email || !password, "Disposable Payload admin login required");
  await page.goto("/admin-login", { waitUntil: "domcontentloaded" });
  await page.getByRole("main").getByLabel("Email").fill(email);
  await page.getByRole("main").getByLabel("Пароль").fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.waitForURL(/\/admin(?:\/|$)/, { timeout: 20_000 });
});

/** One transparent pixel. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("a file chosen in the event form becomes the address of its photo", async ({ page }) => {
  await page.goto("/admin/collections/events/create", { waitUntil: "domcontentloaded" });
  const field = page.locator(".vandrouka-uploadable-url-field").first();
  await expect(field).toBeVisible({ timeout: 30_000 });
  await page.route("**/api/admin/content/media-upload", (route) => route.fulfill({ json: { ok: true, url: "/uploads/cms/example.webp" } }));
  await field.locator('input[type="file"]').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: PIXEL });
  await field.getByRole("button", { name: "Загрузить файл" }).click();
  await expect(field.locator('input[type="text"]')).toHaveValue("/uploads/cms/example.webp");
});

test("an article keeps its language versions, and broken JSON is not saved", async ({ page }) => {
  const title = `QA языковые версии ${Date.now()}`;
  const headers = { Origin: new URL(page.url()).origin };
  const created = await page.request.post("/api/blog-posts", {
    headers,
    data: { title, excerpt: "Короткое описание", content: "Текст статьи", status: "pending" },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { doc } = await created.json();
  try {
    await page.goto(`/admin/collections/blog-posts/${doc.id}`, { waitUntil: "domcontentloaded" });
    const section = page.locator(".collapsible-field").filter({ hasText: "Переводы BE / EN / ZH / RU" });
    const versions = page.getByLabel("Проверенные языковые версии");
    // The panel remembers whether the section was open.
    const openSection = async () => {
      await expect(section).toBeVisible({ timeout: 30_000 });
      if (await section.locator(".collapsible--collapsed").count()) await section.locator("button.collapsible__toggle").click();
      await expect(versions).toBeVisible();
    };
    await openSection();
    const save = page.locator("#action-save");

    await versions.fill('{ "en": { "title": "Mir Castle" ');
    // Payload hides the text of a field error on small screens and marks the field only.
    const problem = page.getByText("Проверьте JSON");
    await expect(problem).toBeAttached();
    await save.click();
    const stored = async () => (await (await page.request.get(`/api/blog-posts/${doc.id}`, { headers })).json()).translations ?? null;
    expect(await stored()).toBeNull();

    await versions.fill('{ "en": { "title": "Mir Castle" } }');
    await expect(problem).not.toBeAttached();
    await save.click();
    await expect.poll(stored).toEqual({ en: { title: "Mir Castle" } });
    await page.reload({ waitUntil: "domcontentloaded" });
    await openSection();
    await expect(versions).toHaveValue(/"title": "Mir Castle"/);
  } finally {
    await page.request.delete(`/api/blog-posts/${doc.id}`, { headers });
  }
});
