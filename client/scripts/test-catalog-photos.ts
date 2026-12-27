/** Photos of the catalog: which address a card asks for, how long it is kept, what happens when it fails. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

import { showStockCover } from "../src/lib/blogCover";
import { catalogPhotoApiUrl, photoNeedsCredit, publicImageSrc, resolveCatalogImageSrc } from "../src/lib/catalogPhoto";

process.env.NEXT_PUBLIC_API_URL = "https://site.test/remote-api/api";
const BASE = "https://site.test/remote-api/api/locations/catalog";
const served = "/api/locations/catalog/mir/photo.webp?v=0123456789abcdef";

// A card shows the version that the catalog names; an address that is going to be saved has none.
assert.equal(catalogPhotoApiUrl("mir", served), `${BASE}/mir/photo.webp?v=0123456789abcdef`);
assert.equal(catalogPhotoApiUrl("mir"), `${BASE}/mir/photo.webp`);
assert.equal(resolveCatalogImageSrc({ id: "mir", name: "Мир", hasStoredPhoto: true, image: served }), `${BASE}/mir/photo.webp?v=current`);

// The path of a stored photo is reached through the public API; any other picture stays as it is.
assert.equal(publicImageSrc(served), `${BASE}/mir/photo.webp?v=0123456789abcdef`);
// Saved routes hold the address without a version, which old visitors may keep a copy of for a year.
for (const saved of ["/api/locations/catalog/mir/photo.webp", `${BASE}/mir/photo.webp`]) assert.equal(publicImageSrc(saved), `${BASE}/mir/photo.webp?v=current`);
for (const image of ["https://site.test/a.webp", "/events-all/a.webp", "data:image/png;base64,AA=="]) assert.equal(publicImageSrc(image), image);
for (const image of [undefined, null, "", "  "]) assert.equal(publicImageSrc(image), undefined);

for (const license of ["cc-by-4.0", "cc-by-sa-3.0", "CC BY-SA 4.0"]) assert.equal(photoNeedsCredit(license), true, license);
for (const license of ["cc0", "cc0-1.0", "public-domain", "pexels-license", "proprietary-approved"]) assert.equal(photoNeedsCredit(license), false, license);

// The service worker leaves the photos of the backend to the browser, which follows their cache rules.
type Handler = (event: { request: { method: string; url: string; mode: string }; respondWith: (answer: unknown) => void }) => void;
const handlers = new Map<string, Handler>();
vm.runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
  URL, Response,
  fetch: async () => new Response(""),
  caches: { open: async () => ({ match: async () => undefined, put: async () => undefined }) },
  self: {
    location: new URL("https://site.test/sw.js"),
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
  },
});
const answeredByWorker = (path: string) => {
  let answered = false;
  handlers.get("fetch")!({
    request: { method: "GET", url: `https://site.test${path}`, mode: "no-cors" },
    respondWith: () => { answered = true; },
  });
  return answered;
};
assert.equal(answeredByWorker("/remote-api/locations/catalog/mir/photo.webp"), false, "a stored copy would hide a replaced photo");
assert.equal(answeredByWorker("/beltrip-logo.webp"), true, "pictures of the site itself are still kept");

// Neither the cover of an article nor the stock picture loads: every address is asked for once.
const asked: string[] = [];
const cover = {
  current: "",
  get src() { return this.current; },
  set src(value: string) {
    this.current = value;
    asked.push(value);
    if (asked.length < 20) showStockCover(this as unknown as HTMLImageElement);
  },
};
cover.src = "https://site.test/uploads/cover.webp";
assert.equal(asked.length, 2);

console.log("Catalog photos: addresses, credits, service worker and article covers passed");
