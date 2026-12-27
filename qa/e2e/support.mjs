import { test as base, expect } from "@playwright/test";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

/**
 * Same as the Playwright `test`, but the page cannot reach the internet: map
 * tiles, fonts and photo hosts get an empty answer, the public route service
 * knows no route. Results then depend only on the code under test.
 */
export const test = base.extend({
  context: async ({ context }, use) => {
    await context.route(
      (url) => /^https?:$/.test(url.protocol) && !LOCAL_HOSTS.has(url.hostname),
      (route) => {
        if (/\/route\/v1\//.test(new URL(route.request().url()).pathname)) {
          return route.fulfill({ json: { code: "NoRoute", routes: [] }, headers: { "access-control-allow-origin": "*" } });
        }
        const type = route.request().resourceType();
        const contentType = type === "script" ? "text/javascript" : type === "stylesheet" ? "text/css" : type === "image" ? "image/svg+xml" : "text/plain";
        const body = type === "image" ? '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' : "";
        return route.fulfill({ status: 200, contentType, body, headers: { "access-control-allow-origin": "*" } });
      },
    );
    await use(context);
  },
});

export { expect };

/** Loaders, skeletons and "loading" states of the application. */
const LOADING = '[aria-busy="true"], [class*="oading"], [class*="keleton"], [class*="pinner"]';
/** Every loaded screen has a visible heading; the chat has the field for a message instead. */
const CONTENT = "h1, h2, textarea";

/**
 * Opens a page and waits until it shows its own content and nothing on it loads any more.
 * Anything measured earlier describes the loader and not the page.
 */
export async function openLoaded(page, path, content = CONTENT) {
  const response = await page.goto(path, { waitUntil: "domcontentloaded" });
  const visible = (selector) => page.locator(selector).filter({ visible: true }).count();
  // One part of a page starts to load after another, so a single quiet moment is not the end.
  let quiet = 0;
  await expect.poll(async () => {
    const loaded = await visible(LOADING) === 0 && await visible(content) > 0;
    quiet = loaded ? quiet + 1 : 0;
    return quiet;
  }, { message: `${path} still loads or shows no content`, timeout: 20_000, intervals: [100] }).toBeGreaterThanOrEqual(5);
  return response;
}

/** Blocks that scroll sideways on purpose, maps, and the menu of the admin panel, which waits beside the screen. */
const SIDEWAYS = [
  ".beltrip-landing-places", '[class*="comparisonTableWrapper"]', '[class*="mobileTabs"]', '[class*="statsStrip"]',
  '[class*="tableWrapper"]', '[class*="weekGrid"]', ".vandrouka-table-wrap", ".collection-list .table-wrap", "aside.nav", ".leaflet-container", "svg",
].join();

/**
 * Names everything that is wider than its place. The page and many blocks hide what does not fit,
 * so the width of the document alone never tells about a part that is cut off.
 */
export async function tooWide(page) {
  const measure = () => page.evaluate((sideways) => {
    const found = [];
    const roots = [document.documentElement, document.body];
    for (const root of roots) root.style.setProperty("overflow-x", "visible", "important");
    const width = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    for (const root of roots) root.style.removeProperty("overflow-x");
    if (width > 2) found.push(`the page +${width}px`);
    for (const block of document.querySelectorAll("body *")) {
      const extra = block.scrollWidth - block.clientWidth;
      if (extra <= 2 || block.clientWidth < 160 || block.matches("input, select, textarea") || block.closest(sideways)) continue;
      const style = getComputedStyle(block);
      if (style.overflowX === "visible" || style.textOverflow === "ellipsis" || !block.checkVisibility({ visibilityProperty: true })) continue;
      // A frame may crop its picture, but not a card that holds one.
      const { right } = block.getBoundingClientRect();
      const outside = [...block.querySelectorAll("*")].filter((part) => part.getBoundingClientRect().right - right > 2);
      if (outside.length > 0 && outside.every((part) => part.matches("img, video, picture"))) continue;
      found.push(`${block.tagName.toLowerCase()}.${String(block.className).split(" ").slice(0, 3).join(".")} +${extra}px`);
    }
    return found;
  }, SIDEWAYS);
  // Parts of the landing slide in from the side: only what stays too wide counts.
  const end = Date.now() + 3_000;
  let found = await measure();
  while (found.length > 0 && Date.now() < end) {
    await page.waitForTimeout(250);
    found = await measure();
  }
  return found;
}
