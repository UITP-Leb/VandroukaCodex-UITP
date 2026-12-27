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

/** The browser loads the list itself, so with it on the screen the buttons work. */
async function openSection(page, resource) {
  await page.goto(`/admin/data?resource=${resource}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator(".vandrouka-pagination")).toBeVisible();
}

/** A field of the editor of the data manager, whose name is a text beside it. */
const editorField = (page, label) => page.getByRole("dialog").locator(".vandrouka-editor-field").filter({ has: page.getByText(label, { exact: true }) });

/** Answers the requests that change a place; the list is read from the server. */
async function answerCatalogSaves(page, answer) {
  const sent = [];
  await page.route(/\/api\/admin\/content\/catalog/, async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fallback();
    const kind = `${request.method()} ${/\/photo$/.test(new URL(request.url()).pathname) ? "photo" : "card"}`;
    sent.push(kind);
    const { status = 200, json } = answer(kind, sent);
    await route.fulfill({ status, json });
  });
  return sent;
}

test("a place is published in one save together with the photo chosen for it", async ({ page }) => {
  // The server publishes a place only when its photo is stored.
  const sent = await answerCatalogSaves(page, (kind, before) =>
    kind === "PATCH card" && !before.includes("POST photo")
      ? { status: 400, json: { error: "Перед публикацией выберите фотографию" } }
      : { json: { ok: true, row: { id: "qa-poi-draft-hidden" } } });
  await openSection(page, "catalog");
  const search = page.getByRole("searchbox");
  await search.fill("QA Draft hidden");
  await page.getByRole("button", { name: "Найти" }).click();
  await page.getByRole("article", { name: "Редактировать: QA Draft hidden" }).click();
  const editor = page.getByRole("dialog", { name: "Редактирование записи" });
  await editor.locator('input[type="file"]').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: PIXEL });
  await editorField(page, "Статус публикации").locator("select").selectOption("published");
  await editor.getByRole("button", { name: "Сохранить изменения" }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Место сохранено. Фото загружено." })).toBeVisible();
  expect(sent).toEqual(["POST photo", "PATCH card"]);
});

test("a second attempt to save a new place changes its draft and creates no other", async ({ page }) => {
  const sent = await answerCatalogSaves(page, (kind) => kind === "POST card"
    ? { status: 201, json: { ok: true, row: { id: "qa-poi-new-draft" } } }
    : { status: 400, json: { error: "Название BE: не длиннее 200 символов" } });
  await openSection(page, "catalog");
  await page.getByRole("button", { name: "Добавить место" }).click();
  await editorField(page, "Название (основное)").locator("input").fill("QA новое место");
  await page.getByRole("button", { name: "Сохранить черновик" }).click();
  const refusal = page.getByRole("alert").filter({ hasText: "Название BE" });
  await expect(refusal).toBeVisible();
  await page.getByRole("button", { name: "Сохранить изменения" }).click();
  await expect.poll(() => sent).toEqual(["POST card", "PATCH card", "PATCH card"]);
  await expect(editorField(page, "Название (основное)").locator("input")).toHaveValue("QA новое место");
});

test("a late answer to a save does not touch the record opened after it", async ({ page }) => {
  let refuse;
  await page.route(/\/api\/admin\/content\/catalog/, async (route) => {
    const method = route.request().method();
    if (method === "GET") return route.fallback();
    if (method === "POST") return route.fulfill({ status: 201, json: { ok: true, row: { id: "qa-poi-new-draft" } } });
    await new Promise((resolve) => { refuse = resolve; });
    await route.fulfill({ status: 400, json: { error: "Название BE: не длиннее 200 символов" } });
  });
  await openSection(page, "catalog");
  const name = editorField(page, "Название (основное)").locator("input");
  await page.getByRole("button", { name: "Добавить место" }).click();
  await name.fill("QA новое место");
  await page.getByRole("button", { name: "Сохранить черновик" }).click();
  await expect.poll(() => Boolean(refuse)).toBe(true);
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await page.locator(".vandrouka-catalog-card").first().click();
  await expect(name).not.toHaveValue("QA новое место");
  refuse();
  await expect(page.getByRole("alert").filter({ hasText: "Название BE" })).toBeVisible();
  const [saved] = await Promise.all([
    page.waitForRequest((request) => request.method() === "PATCH"),
    page.getByRole("button", { name: "Сохранить изменения" }).click(),
  ]);
  expect(saved.url()).not.toContain("qa-poi-new-draft");
  refuse();
});

test("a text typed while a picture uploads stays in the form, and a closed form stays closed", async ({ page }) => {
  let finishUpload;
  await page.route("**/api/admin/content/media-upload", async (route) => {
    await new Promise((resolve) => { finishUpload = resolve; });
    await route.fulfill({ json: { ok: true, url: "/uploads/cms/example.webp" } });
  });
  await openSection(page, "news");
  const image = editorField(page, "Изображение");
  const title = editorField(page, "Заголовок").locator("input");
  const writeDuringUpload = async () => {
    await page.getByRole("button", { name: "Добавить новость" }).click();
    await image.locator('input[type="file"]').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: PIXEL });
    finishUpload = undefined;
    await image.getByRole("button", { name: "Загрузить", exact: true }).click();
    await expect.poll(() => Boolean(finishUpload)).toBe(true);
    await title.fill("Набрано во время загрузки");
  };
  await writeDuringUpload();
  finishUpload();
  await expect(image.locator('input:not([type="file"])')).toHaveValue("/uploads/cms/example.webp");
  await expect(title).toHaveValue("Набрано во время загрузки");
  await page.getByRole("button", { name: "Отмена", exact: true }).click();

  await writeDuringUpload();
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  const answered = page.waitForResponse("**/api/admin/content/media-upload");
  finishUpload();
  await answered;
  await page.waitForTimeout(500);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the answer to archiving a place leaves the record opened after it", async ({ page }) => {
  let answer;
  await page.route(/\/api\/admin\/content\/catalog/, async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    await new Promise((resolve) => { answer = resolve; });
    await route.fulfill({ json: { ok: true, row: { id: "qa-poi-archived" } } });
  });
  await openSection(page, "catalog");
  await page.locator(".vandrouka-catalog-card").first().getByRole("button", { name: "В архив" }).click();
  await expect.poll(() => Boolean(answer)).toBe(true);
  await page.getByRole("button", { name: "Добавить место" }).click();
  const name = editorField(page, "Название (основное)").locator("input");
  await name.fill("Набрано во время ответа");
  answer();
  await expect(page.getByRole("status").filter({ hasText: "Место отправлено в архив." })).toBeAttached();
  await expect(name).toHaveValue("Набрано во время ответа");
});

for (const [resource, field, answered, change] of [
  ["trips", "Название", "Поездка сохранена.", "name"],
  ["users", "Имя", "Пользователь сохранён.", "name"],
]) {
  test(`the form of the ${resource} section sends only what was changed in it`, async ({ page }) => {
    // The member can change the other fields while the form is open.
    const sent = [];
    await page.route(`**/api/admin/operations/${resource}/*`, async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true, row: {} } });
    });
    await openSection(page, resource);
    const edit = page.getByRole("button", { name: "Изменить", exact: true }).first();
    const saved = page.getByRole("status").filter({ hasText: answered });
    await edit.click();
    await editorField(page, field).locator("input").fill("QA новое название");
    await page.getByRole("button", { name: "Сохранить изменения" }).click();
    await expect(saved).toBeVisible();
    expect(sent).toEqual([{ [change]: "QA новое название" }]);

    await edit.click();
    await page.getByRole("button", { name: "Сохранить изменения" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(saved).toBeVisible();
    expect(sent).toHaveLength(1);
  });
}
