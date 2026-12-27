import { test, expect } from "./support.mjs";

const admin = { email: process.env.QA_ADMIN_EMAIL, password: process.env.QA_ADMIN_PASSWORD };
const words = (count) => Array.from({ length: count }, (_, index) => `слово${index}`).join(" ");

const post = (id, values = {}) => ({
  id: String(id), slug: `post-${id}`, title: `Статья номер ${id}`, excerpt: `Короткий анонс статьи ${id}`,
  content: `## Раздел ${id}\n\n${words(500)}\n\nКонец статьи ${id}`,
  category: "routes", tags: ["Минск"], author: { name: "Анна Шпак", avatar: "", role: "Автор" },
  publishedAt: "2026-09-01T10:00:00.000Z", readingTime: 3, coverImage: "/dipriz.webp", featured: false, ...values,
});

async function servePosts(page, posts) {
  const requested = [];
  await page.route("**/api/blog/posts*", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    requested.push(new URL(route.request().url()).searchParams.get("locale"));
    return route.fulfill({ json: { posts } });
  });
  return requested;
}

async function login(page) {
  test.skip(!process.env.QA_ORGANIZER_EMAIL, "Disposable QA account required");
  await page.goto("/ru/auth", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Принять", exact: true }).click({ timeout: 2000 }).catch(() => {});
  await page.getByLabel("Электронная почта", { exact: true }).fill(process.env.QA_ORGANIZER_EMAIL);
  await page.getByLabel("Пароль", { exact: true }).fill(process.env.QA_ORGANIZER_PASSWORD);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.waitForURL(/\/ru\/(dashboard|onboarding|register)/, { timeout: 15_000 });
}

test("an article opens from its beginning, leads to a similar one and returns to the place in the list", async ({ page }) => {
  await servePosts(page, [1, 2, 3, 4, 5, 6].map((id) => post(id)));
  await page.goto("/ru/blog");
  const card = page.getByRole("article", { name: "Статья номер 6" });
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(100);
  await card.getByRole("heading").click();

  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("Статья номер 6");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(heading).toBeInViewport();

  const similar = page.getByRole("button", { name: "Статья номер 2" });
  await similar.scrollIntoViewIfNeeded();
  await similar.click();
  await expect(heading).toHaveText("Статья номер 2");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.getByRole("button", { name: "Назад к блогу" }).click();
  await expect(card).toBeVisible();
  // A web font that arrives late moves the list by a few pixels.
  await expect.poll(() => page.evaluate((before) => Math.abs(window.scrollY - before), scrolled)).toBeLessThan(10);
});

test("the cover, the category and a long title of an article do not cover each other", async ({ page }) => {
  const title = "Большое путешествие по замкам, усадьбам и паркам Беларуси на выходные вместе с детьми, друзьями и всеми, кто любит дорогу";
  await servePosts(page, [post(1, { title })]);
  await page.goto("/ru/blog");
  await page.getByRole("article", { name: title }).getByRole("heading").click();
  const heading = page.getByRole("heading", { level: 1, name: title });
  await expect(heading).toBeVisible();
  const { width, height } = page.viewportSize();
  for (const [screen, cover] of [[width, 100], [768, 70]]) {
    await page.setViewportSize({ width: screen, height });
    const boxes = await heading.evaluate((node) => {
      const content = node.parentElement;
      const hero = content.parentElement;
      const rect = (element) => element.getBoundingClientRect().toJSON();
      return { hero: rect(hero), content: rect(content), image: rect(hero.querySelector("img")) };
    });
    expect(boxes.content.top).toBeGreaterThanOrEqual(boxes.hero.top);
    expect(boxes.content.bottom).toBeLessThanOrEqual(boxes.hero.bottom + 1);
    expect(boxes.content.top - boxes.image.top, `visible part of the cover at ${screen}px`).toBeGreaterThanOrEqual(cover);
  }
});

test("the saved list holds the saved articles only, in the language of the page and with their text", async ({ page }) => {
  await login(page);
  const requested = await servePosts(page, [post(1), post(2)]);
  await page.goto("/en/dashboard/blog");
  await page.getByRole("article", { name: "Статья номер 1" }).getByRole("button", { name: "Save", exact: true }).click();
  await page.goto("/en/dashboard/saved");
  await expect(page.getByRole("article")).toHaveCount(1);
  expect(new Set(requested)).toEqual(new Set(["en"]));
  await page.getByRole("article", { name: "Статья номер 1" }).getByRole("heading").click();
  await expect(page.getByText("Конец статьи 1")).toBeAttached();
  await expect(page.getByRole("heading", { name: "Раздел 1" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Â");
});

test("the bookmark of an article is set and removed with Enter, the article itself opens from its card", async ({ page }) => {
  await login(page);
  await servePosts(page, [post(1)]);
  const card = page.getByRole("article", { name: "Статья номер 1" });
  const heading = page.getByRole("heading", { level: 1, name: "Статья номер 1" });
  await page.goto("/en/dashboard/blog");
  await card.getByRole("button", { name: "Save", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(card.getByRole("button", { name: "Remove from saved", exact: true })).toBeFocused();
  await expect(heading).toHaveCount(0);

  await page.goto("/en/dashboard/saved");
  await card.getByRole("button", { name: "Remove from saved", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(card).toHaveCount(0);
  await expect(heading).toHaveCount(0);

  await page.goto("/en/dashboard/blog");
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(heading).toBeVisible();
});

test("a long article is not cut in silence, and an expired token does not turn the author away", async ({ page }) => {
  await login(page);
  const sent = [];
  await page.route("**/api/blog/posts", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent.push(route.request().headers().authorization);
    return sent.length === 1 ? route.fulfill({ status: 401, json: { error: "expired" } }) : route.fulfill({ status: 201, json: { id: 1 } });
  });
  await page.goto("/ru/dashboard/blog");
  await page.getByRole("button", { name: "Предложить статью" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Заголовок").fill("Выходные на Нарочи");
  await dialog.getByLabel("Короткое описание").fill("Как провести два дня у самого большого озера страны.");
  const text = dialog.getByLabel("Текст статьи");
  const submit = dialog.getByRole("button", { name: "Отправить на проверку" });

  await text.fill("Т".repeat(12_001));
  await submit.click();
  await expect(page.getByText("Слишком длинный текст", { exact: false })).toBeVisible();
  expect(sent).toHaveLength(0);
  await expect(text).toHaveValue("Т".repeat(12_001));
  // On a phone the message lies over the button for a moment, and a pointer resting on it holds it there.
  await page.mouse.move(0, 0);
  await expect(page.getByText("Слишком длинный текст", { exact: false })).toBeHidden({ timeout: 15_000 });

  await text.fill("Т".repeat(12_000));
  await submit.click();
  await expect(page.getByText("Статья отправлена на проверку")).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatch(/^Bearer /);
});

test("an article with a Belarusian address opens from the journal; an unknown address answers 404 with a way back", async ({ page }) => {
  test.skip(!admin.email || !admin.password, "Disposable Payload admin login required");
  const headers = { Origin: process.env.QA_BASE_URL || "http://127.0.0.1:3100" };
  const login = await page.request.post("/api/admin-users/login", { headers, data: admin });
  expect(login.status(), await login.text()).toBe(200);
  const title = `Свята ў Мінску ${Date.now()}`;
  const created = [];
  const create = async (collection, data) => {
    const response = await page.request.post(`/api/${collection}`, { headers, data });
    expect(response.status(), await response.text()).toBe(201);
    const { doc } = await response.json();
    created.push(`/api/${collection}/${doc.id}`);
    return doc;
  };
  try {
    const article = await create("blog-posts", {
      title, excerpt: "Кароткае апісанне", content: `${words(1000)}\n\nКанец артыкула`, status: "approved",
      source_locale: "be", category: "tips", cover_image: "/dipriz.webp", reading_time: null,
    });
    expect(article.reading_time).toBe(6);
    expect(article.slug).toMatch(/^свята-ў-мінску-\d+$/);

    await page.goto("/be/journal");
    const card = page.getByRole("link", { name: title });
    await expect(card).toContainText("Парады");
    await card.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page.getByText("Канец артыкула")).toBeAttached();

    const direct = await page.request.get(`/be/article/${encodeURIComponent(article.slug)}`);
    expect(direct.status()).toBe(200);
    expect(await direct.text(), "the server sends the article itself").toContain("Канец артыкула");

    const typed = await create("blog-posts", {
      title: `Скідка ${title}`, slug: `скідка-50%-${Date.now()}`, excerpt: "Кароткае апісанне", content: "Тэкст артыкула",
      status: "approved", source_locale: "be", category: "tips", cover_image: "/dipriz.webp",
    });
    await page.goto("/be/journal");
    await page.getByRole("link", { name: typed.title }).click();
    await expect(page.getByRole("heading", { level: 1 }), "an address that an editor typed").toHaveText(typed.title);

    const event = await create("events", {
      title: `Фэст ў вёсцы ${Date.now()}`, category: "Фестивали", description: "Апісанне падзеі", status: "published",
      verification_status: "verified", event_date: "2027-06-05", image: "/dipriz.webp", location: "Мінск",
      photo_source_type: "manual", photo_source_url: "https://example.test/photo", photo_license_code: "QA", photo_attribution: "QA", photo_verified_at: "2026-01-01",
    });
    const eventPage = await page.request.get(`/be/event/${encodeURIComponent(event.slug)}`);
    expect(eventPage.status()).toBe(200);
    expect(await eventPage.text()).toContain("Апісанне падзеі");
  } finally {
    for (const path of created) await page.request.delete(path, { headers });
  }

  for (const [path, text, back, list] of [
    ["/en/article/gone", "Article not found", "To journal", "/en/journal"],
    ["/en/event/gone", "Event not found", "Back to events", "/en/events"],
    ["/en/no-such-page", "Page not found", "Back to home", "/en"],
    ["/en/no/such/page", "Page not found", "Back to home", "/en"],
  ]) {
    const response = await page.goto(path);
    expect(response.status(), path).toBe(404);
    expect(await response.text(), path).toContain('<meta name="robots" content="noindex"/>');
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(text);
    await expect(page.getByRole("banner")).toBeVisible();
    await expect(page.getByRole("link", { name: back })).toHaveAttribute("href", list);
  }
});

test("a page shows the formatting that the editor offers", async ({ page }) => {
  const textNode = (text, format = 0) => ({ type: "text", text, format });
  const block = (type, children, more = {}) => ({ type, children, ...more });
  const body = { root: block("root", [
    block("paragraph", [textNode("Старая цена 50 BYN", 4), textNode(" H"), textNode("2", 32), textNode("O м"), textNode("2", 64)]),
    block("paragraph", [textNode("По центру")], { format: "center" }),
    block("paragraph", [textNode("С отступом")], { indent: 1 }),
    { type: "horizontalrule" },
    block("list", [
      block("listitem", [textNode("Паспорт")], { checked: true }),
      block("listitem", [textNode("Билеты")], { checked: false }),
    ], { listType: "check", tag: "ul" }),
    block("list", [
      block("listitem", [textNode("Третий шаг")], { value: 3 }),
      block("listitem", [block("list", [block("listitem", [textNode("Подробность")], { value: 1 })], { listType: "bullet", tag: "ul" })], { value: 4 }),
      block("listitem", [textNode("Четвёртый шаг")], { value: 4 }),
    ], { listType: "number", tag: "ol", start: 3 }),
  ]) };
  await page.route("**/api/cms/pages/about*", (route) => route.fulfill({ json: { page: { id: 1, slug: "about", locale: "ru", status: "published", title: "О платформе", body, blocks: [] } } }));
  await page.goto("/ru/about");
  await expect(page.locator("s")).toHaveText("Старая цена 50 BYN");
  await expect(page.locator("sub")).toHaveText("2");
  await expect(page.locator("sup")).toHaveText("2");
  await expect(page.getByText("По центру")).toHaveCSS("text-align", "center");
  await expect(page.getByText("С отступом")).toHaveCSS("margin-left", "32px");
  const rule = await page.locator("hr").boundingBox();
  expect(rule.width).toBeGreaterThan(200);
  await expect(page.getByRole("listitem").filter({ hasText: "Паспорт" }).getByRole("checkbox")).toBeChecked();
  await expect(page.getByRole("listitem").filter({ hasText: "Билеты" }).getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByRole("listitem").filter({ hasText: "Третий шаг" })).toHaveJSProperty("value", 3);
  await expect(page.getByRole("listitem").filter({ hasText: "Четвёртый шаг" })).toHaveJSProperty("value", 4);
});
