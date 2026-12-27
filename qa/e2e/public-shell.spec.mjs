import { test, expect } from "./support.mjs";

const locales = ["ru", "be", "en", "zh"];
const top = (locator) => locator.evaluate((element) => Math.round(element.getBoundingClientRect().top));
const width = (locator) => locator.evaluate((element) => Math.round(element.getBoundingClientRect().width));

async function open(page, path) {
  await page.goto(path, { waitUntil: "load" });
  await page.getByRole("button", { name: "Принять", exact: true }).click({ timeout: 1500 }).catch(() => {});
}

/** Contrast of the text of an element against its own solid background. */
const contrast = (locator) => locator.evaluate((element) => {
  const channel = (value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
  const luminance = (color) => {
    const [r, g, b] = color.match(/[\d.]+/g).map(Number);
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const { color, backgroundColor } = getComputedStyle(element);
  const [light, dark] = [luminance(color), luminance(backgroundColor)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`the public header stays in view while the page scrolls at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    for (const path of ["/ru/tariffs", "/ru/about", "/ru/planner"]) {
      await open(page, path);
      const header = page.locator("header").first();
      await page.mouse.move(viewport.width / 2, viewport.height / 2);
      await page.mouse.wheel(0, 400);
      await expect.poll(() => page.evaluate(() => window.scrollY), { message: path }).toBeGreaterThan(200);
      await expect.poll(() => top(header), { message: path }).toBe(0);
      expect(await header.evaluate((element) => element.contains(document.elementFromPoint(innerWidth / 2, 20))), path).toBe(true);
    }
  });
}

test("reading pages keep their width on a wide screen", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  for (const [path, limit] of [["/ru/privacy", 800], ["/ru/terms", 800], ["/ru/contacts", 800], ["/ru/faq", 1100], ["/ru/about", 1240]]) {
    await open(page, path);
    expect(await width(page.locator("main > *").first()), path).toBeLessThanOrEqual(limit);
    expect(await width(page.locator("footer > *").first()), path).toBeLessThanOrEqual(1440);
  }
});

for (const viewport of [320, 390, 768]) {
  test(`the landing header fits a screen of ${viewport}px in every language`, async ({ page }) => {
    await page.setViewportSize({ width: viewport, height: 640 });
    for (const locale of locales) {
      for (const path of ["events", "journal"]) {
        await open(page, `/${locale}/${path}`);
        // The page takes the system font, and that of a test machine may be wider than any visitor's.
        await page.addStyleTag({ content: "* { font-family: Arial, 'Liberation Sans', sans-serif !important; }" });
        const right = (selector) => page.locator(selector).evaluate((element) => element.getBoundingClientRect().right);
        expect(await right(".beltrip-landing-menu-toggle"), `${locale} ${path}`).toBeLessThanOrEqual(viewport);
        const login = page.locator(".beltrip-header-login");
        const text = await login.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getBoundingClientRect().width <= element.clientWidth;
        });
        expect(text, `${locale} ${path}: the sign-in label is cut`).toBe(true);
        const spare = await page.locator(".beltrip-language-select").evaluate((element) => {
          const style = getComputedStyle(element);
          const canvas = document.createElement("canvas").getContext("2d");
          canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          return element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
            - canvas.measureText(element.selectedOptions[0].text).width;
        });
        expect(spare, `${locale} ${path}: the language is cut`).toBeGreaterThanOrEqual(-1);
      }
    }
  });
}

test("the language of a public page can be read in the phone header", async ({ page }) => {
  for (const phone of [320, 390]) {
    await page.setViewportSize({ width: phone, height: 700 });
    for (const locale of locales) {
      await open(page, `/${locale}/tariffs`);
      const select = page.locator("header select");
      const spare = await select.evaluate((element) => {
        const style = getComputedStyle(element);
        const canvas = document.createElement("canvas").getContext("2d");
        canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const text = canvas.measureText(element.selectedOptions[0].text).width;
        // About 20px at the end belong to the arrow of the list.
        return element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 20 - text;
      });
      expect(spare, `${locale} at ${phone}px`).toBeGreaterThanOrEqual(0);
      const menu = await page.locator('[aria-controls="public-mobile-navigation"]').boundingBox();
      expect(menu.x + menu.width, `${locale} at ${phone}px`).toBeLessThanOrEqual(phone);
    }
  }
});

test("the footer leads to the questions and the contacts", async ({ page }) => {
  for (const path of ["/en", "/en/tariffs"]) {
    await open(page, path);
    for (const target of ["faq", "contacts"]) {
      await expect(page.locator(`footer a[href$="/en/${target}"]`), `${path} -> ${target}`).toHaveCount(1);
    }
  }
});

for (const viewport of [{ width: 375, height: 553 }, { width: 844, height: 390 }]) {
  test(`the sign-in heading is not covered by the picture at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    for (const [path, name] of [["/ru/auth", "Вход в аккаунт"], ["/ru/register", "Создайте аккаунт"]]) {
      await open(page, path);
      const heading = page.getByRole("heading", { name });
      await expect(heading).toBeVisible();
      const uncovered = await heading.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(box.x + 20, box.y + box.height / 2));
      });
      expect(uncovered, path).toBe(true);
      expect(await page.getByRole("textbox").first().evaluate((element) => element.getBoundingClientRect().height), path).toBeGreaterThan(30);
    }
  });
}

test("main buttons of the public pages can be read in the dark theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await open(page, "/ru/tariffs");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await contrast(page.getByRole("button", { name: "Личный кабинет" }))).toBeGreaterThan(4.5);
  expect(await contrast(page.getByRole("button", { name: "Выбрать тариф" }).or(page.getByRole("link", { name: "Выбрать тариф" })).first())).toBeGreaterThan(4.5);
  for (const [path, name] of [["/ru/contacts", "Отправить сообщение"], ["/ru/cooperation", "Отправить заявку"]]) {
    await open(page, path);
    expect(await contrast(page.locator("main form button[type=submit]", { hasText: name }).first()), path).toBeGreaterThan(4.5);
  }
});

test("the comparison of the tariffs keeps its words whole on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "/ru/tariffs");
  const names = page.locator("table tbody td:first-child");
  await expect(names.first()).toBeVisible();
  const broken = await names.evaluateAll((cells) => cells.flatMap((cell) => {
    const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const split = [];
    while (texts.nextNode()) {
      for (const word of texts.currentNode.data.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(texts.currentNode, word.index);
        range.setEnd(texts.currentNode, word.index + word[0].length);
        if (new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) split.push(word[0]);
      }
    }
    return split;
  }));
  expect(broken).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
