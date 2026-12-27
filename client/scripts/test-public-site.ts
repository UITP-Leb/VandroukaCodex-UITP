/** What the public site tells browsers and search engines: page metadata, the sitemap and the service worker. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import sitemap from "../src/app/sitemap";
import { createPageMetadata, SITE_URL } from "../src/lib/seo";

let passed = 0;
async function test(name: string, run: () => void | Promise<void>) {
  await run();
  passed += 1;
  console.log(`PASS ${name}`);
}

await test("a page title names the site once", () => {
  const title = (value?: string) => createPageMetadata("/", value, undefined, "ru", { siteName: "BELTRIP" }).title;
  assert.deepEqual(title("Тарифы"), { absolute: "Тарифы | BELTRIP" });
  assert.deepEqual(title("BELTRIP — планировщик путешествий"), { absolute: "BELTRIP — планировщик путешествий" });
  assert.deepEqual(title(), { absolute: "BELTRIP — планировщик путешествий по Беларуси" });
});

await test("the preview image has the full address of the site", () => {
  const image = (defaultOgImage?: string) => {
    const metadata = createPageMetadata("/", undefined, undefined, "ru", { defaultOgImage });
    const [first] = metadata.openGraph!.images as Array<{ url: string }>;
    assert.deepEqual(metadata.twitter!.images, [first!.url]);
    return first!.url;
  };
  assert.equal(image(), `${SITE_URL}/opengraph-image`);
  assert.equal(image("/uploads/site/preview.png"), `${SITE_URL}/uploads/site/preview.png`);
  assert.equal(image("https://cdn.example.test/preview.png"), "https://cdn.example.test/preview.png");
});

await test("the sitemap offers the planner and no page that is closed to search engines", () => {
  const urls = sitemap().map((entry) => entry.url);
  assert.ok(urls.includes(`${SITE_URL}/ru/planner`));
  for (const path of ["/ru/privacy", "/ru/terms"]) assert.ok(!urls.includes(`${SITE_URL}${path}`), path);
  assert.equal(new Set(urls).size, urls.length);
});

/** Runs the worker of the live site with a fake network and returns its answer to a request. */
function startWorker(network: (url: string, mode?: string) => Response | Promise<Response>) {
  const listeners = new Map<string, (event: unknown) => void>();
  const stores = new Map<string, Map<string, Response>>();
  const requests: string[] = [];
  const url = (input: string | { url: string }) => (typeof input === "string" ? input : input.url);
  vm.runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    URL,
    Response,
    self: {
      location: new URL("https://site.example.test/sw.js"),
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    },
    caches: {
      open: async (name: string) => {
        const store = stores.get(name) ?? stores.set(name, new Map()).get(name)!;
        return {
          match: async (request: { url: string }) => store.get(request.url)?.clone(),
          put: async (request: { url: string }, response: Response) => { store.set(request.url, response); },
        };
      },
    },
    fetch: async (input: string | { url: string }, init?: { mode?: string }) => {
      requests.push(url(input));
      return network(url(input), init?.mode);
    },
  });
  return {
    requests,
    load: (address: string) => new Promise<Response>((resolve, reject) => {
      listeners.get("fetch")!({
        request: { url: address, method: "GET", mode: "no-cors" },
        respondWith: (answer: Promise<Response>) => { answer.then(resolve, reject); },
      });
    }),
  };
}
const TILE = "https://tile.openstreetmap.org/7/74/41.png";

await test("a map tile is kept and a refusal of the map server is not", async () => {
  let status = 429;
  const worker = startWorker(() => new Response("tile", { status }));
  assert.equal((await worker.load(TILE)).status, 429);
  status = 200;
  assert.equal((await worker.load(TILE)).status, 200, "the tile is requested again after a refusal");
  assert.equal((await worker.load(TILE)).status, 200);
  assert.equal(worker.requests.length, 2, "the third load comes from the cache");
});
await test("a tile whose answer may not be read is shown and not kept", async () => {
  const worker = startWorker((_url, mode) => {
    if (mode === "cors") throw new TypeError("Failed to fetch");
    return new Response("tile");
  });
  assert.equal((await worker.load(TILE)).status, 200);
  assert.equal((await worker.load(TILE)).status, 200);
  assert.equal(worker.requests.length, 4);
});

console.log(`Public site: ${passed} checks passed`);
