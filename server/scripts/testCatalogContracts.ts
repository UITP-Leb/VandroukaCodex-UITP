import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { readFileSync } from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import sharp from "sharp";

import {
  catalogContentIsPublic,
  isAllowedPhotoLicense,
  isBelarusCoordinate,
  isPhotoPublishable,
  isPublicIpAddress,
  normalizeCatalogCategory,
  parseCatalogPriceQuery,
  publicRating,
  validatePublicRemoteUrl,
} from "../src/catalog/contracts.js";
import { wishWordPatterns } from "../src/catalog/wishSearch.js";
import type { LocationRow } from "../src/rag/indexer.js";
import { TOP_BELARUS_ATTRACTIONS } from "../src/seeds/attractions.js";
import { ATTRACTION_TRANSLATIONS } from "../src/seeds/attractionTranslations.js";
import { ATTRACTIONS_BATCH_02 } from "../src/seeds/attractionsBatch02.js";
import { ATTRACTIONS_BATCH_03_NATURE } from "../src/seeds/attractionsBatch03Nature.js";
import { ATTRACTIONS_BATCH_04_NATURE } from "../src/seeds/attractionsBatch04Nature.js";
import { ATTRACTIONS_BATCH_05_2_NATURE } from "../src/seeds/attractionsBatch05_2Nature.js";
import { BELARUS_BY_CATALOG_REGISTRY } from "../src/catalog/belarusByRegistry.js";

// The indexer module needs a connection string to load; nothing here connects.
process.env.DATABASE_URL ??= "postgresql://localhost/unused";
const { locationToChunk } = await import("../src/rag/indexer.js");
const { isConfidentPhotoCandidate, photoTitleNamesPlace } = await import("../src/catalog/photoIdentity.js");
const { estimatedDurationMinutes } = await import("../src/seeds/locationCatalog.js");
const { probeCatalogPhotoFromUrl } = await import("../src/catalog/photos.js");

const categories = new Map<string, string>([
  ["culture", "culture"],
  ["museum", "culture"],
  ["food", "food"],
  ["restaurant", "food"],
  ["nature", "nature"],
  ["active-recreation", "entertainment"],
  ["entertainment", "entertainment"],
  ["zoo", "entertainment"],
]);

for (const [input, expected] of categories) {
  assert.equal(normalizeCatalogCategory(input), expected, `${input} category mapping`);
}

assert.equal(catalogContentIsPublic({ isActive: true, contentStatus: "published" }), true);
for (const contentStatus of ["draft", "pending", "rejected", "archived"] as const) {
  assert.equal(catalogContentIsPublic({ isActive: true, contentStatus }), false, contentStatus);
}
assert.equal(catalogContentIsPublic({ isActive: false, contentStatus: "published" }), false);

assert.deepEqual(parseCatalogPriceQuery({ minPrice: "10", maxPrice: "25" }), {
  minPrice: 10,
  maxPrice: 25,
  unknownPrice: "include",
});
assert.deepEqual(parseCatalogPriceQuery({ unknownPrice: "only" }), {
  minPrice: null,
  maxPrice: null,
  unknownPrice: "only",
});
assert.throws(() => parseCatalogPriceQuery({ minPrice: "30", maxPrice: "20" }));
assert.throws(() => parseCatalogPriceQuery({ minPrice: "-1" }));
assert.throws(() => parseCatalogPriceQuery({ unknownPrice: "secret" }));

assert.equal(publicRating(4.8), 4.8);
assert.equal(publicRating(4.76), 4.8);
assert.equal(publicRating(5), 5);
for (const hidden of [null, 0, -1, 6, Number.NaN]) assert.equal(publicRating(hidden), null);

assert.equal(isAllowedPhotoLicense("CC-BY-4.0"), true);
assert.equal(isAllowedPhotoLicense("CC BY-SA 4.0"), true);
assert.equal(isAllowedPhotoLicense("public-domain"), true);
assert.equal(isAllowedPhotoLicense("unknown"), false);
assert.equal(
  isPhotoPublishable({
    approved: true,
    attribution: "Photographer",
    licenseCode: "CC-BY-4.0",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Example.jpg",
    verifiedAt: new Date("2026-07-31T00:00:00Z"),
  }),
  true,
);
assert.equal(
  isPhotoPublishable({
    approved: true,
    attribution: "",
    licenseCode: "CC-BY-4.0",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Example.jpg",
    verifiedAt: new Date("2026-07-31T00:00:00Z"),
  }),
  false,
);
assert.equal(
  isPhotoPublishable({
    approved: true,
    attribution: "Photographer",
    licenseCode: "CC-BY-4.0",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Example.jpg",
    verifiedAt: "not-a-date",
  }),
  false,
);

for (const address of [
  "127.0.0.1",
  "10.0.0.1",
  "172.16.0.1",
  "192.168.1.1",
  "169.254.1.1",
  "0.0.0.0",
  "::1",
  "fc00::1",
  "fe80::1",
  "2001:db8::1",
  "::ffff:7f00:1",
]) {
  assert.equal(isPublicIpAddress(address), false, `${address} must be blocked`);
}
assert.equal(isPublicIpAddress("8.8.8.8"), true);
assert.equal(isPublicIpAddress("2606:4700:4700::1111"), true);

for (const unsafe of [
  "data:image/png;base64,AAAA",
  "file:///etc/passwd",
  "http://127.0.0.1/image.jpg",
  "http://localhost/image.jpg",
  "http://user:pass@example.com/image.jpg",
  "https://[::1]/image.jpg",
]) {
  assert.throws(() => validatePublicRemoteUrl(unsafe), unsafe);
}
assert.equal(validatePublicRemoteUrl("https://commons.wikimedia.org/example.jpg").hostname, "commons.wikimedia.org");
assert.equal(isBelarusCoordinate(53.9, 27.56), true);
assert.equal(isBelarusCoordinate(55.75, 37.61), false);
assert.equal(isBelarusCoordinate(0, 0), false);

const supplierReference = "supplier-contract-0042";
const ragRow = {
  id: "contract-place",
  name: "Contract place",
  description: "Public description",
  category: "culture",
  entry_fee: "12",
  entry_fee_source_reference: supplierReference,
  entry_fee_verified_at: "2026-07-31",
} as LocationRow;
const ragChunk = locationToChunk(ragRow);
assert.match(ragChunk.content, /Подтверждённая стоимость входа: 12 BYN/);
assert.ok(!JSON.stringify(ragChunk).includes(supplierReference), "RAG content must not include supplier/internal references");
assert.doesNotMatch(locationToChunk({ ...ragRow, entry_fee_verified_at: null }).content, /12 BYN/);

for (const [label, minutes] of [
  ["1-2 часа", 90], ["1,5-2,5 часа", 120], ["1,5-2 часа", 105], ["30-60 минут", 45], ["2 часа", 120],
  ["полдня-день", 360], ["1 день", 480], ["по договорённости", null],
] as const) {
  assert.equal(estimatedDurationMinutes(label), minutes, `${label} in minutes`);
}
for (const place of TOP_BELARUS_ATTRACTIONS) {
  assert.ok(estimatedDurationMinutes(place.estimatedTime), `${place.id}: the visit duration is readable`);
}

// The bundled places: one record per place, texts for visitors only, points of the sources.
const kilometres = (a: [number, number], b: [number, number]) =>
  Math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * Math.cos((a[0] * Math.PI) / 180));
const comparableName = (value: string) => value.toLocaleLowerCase("ru").replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, "");
const bundledNames = new Map<string, (typeof TOP_BELARUS_ATTRACTIONS)[number][]>();
for (const place of TOP_BELARUS_ATTRACTIONS) {
  const key = comparableName(place.name);
  for (const other of bundledNames.get(key) ?? []) {
    assert.ok(kilometres(place.coordinates, other.coordinates) > 5, `${place.id} and ${other.id} are one place`);
  }
  bundledNames.set(key, [...(bundledNames.get(key) ?? []), place]);

  const translated = ATTRACTION_TRANSLATIONS[place.id];
  for (const text of [place.name, place.description, ...Object.values(translated ?? {})]) {
    assert.ok(text.trim(), `${place.id}: empty text`);
    assert.doesNotMatch(text, /&[a-z]+;|visitor|event-|(Область|Вобласць):|地区：|каталогу |паводле каталога|目录/i, `${place.id}: working notes in a public text`);
  }
  if (translated) {
    assert.notEqual(translated.descriptionBe, place.description, `${place.id}: Belarusian text`);
    assert.match(translated.descriptionZh, /\p{Script=Han}/u, `${place.id}: Chinese text`);
  }
}
const bundledById = new Map(TOP_BELARUS_ATTRACTIONS.map((place) => [place.id, place]));
for (const id of Object.keys(ATTRACTION_TRANSLATIONS)) assert.ok(bundledById.has(id), `${id}: translation without a place`);
for (const source of [
  ...ATTRACTIONS_BATCH_02, ...ATTRACTIONS_BATCH_03_NATURE, ...ATTRACTIONS_BATCH_04_NATURE, ...ATTRACTIONS_BATCH_05_2_NATURE,
]) {
  const place = bundledById.get(source.id);
  if (place) assert.ok(kilometres(place.coordinates, source.coordinates) < 2, `${place.id}: the point differs from its source`);
}

// Values that the interface translates through its dictionary.
const dictionary = JSON.parse(readFileSync(resolve("../client/src/i18n/catalogTerms.json"), "utf8")) as Record<string, Record<string, unknown>>;
const comparableTerm = (value: string) => value.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const knownTerms = Object.fromEntries(Object.entries(dictionary).map(([field, terms]) => [field, new Set(Object.keys(terms).map(comparableTerm))]));
for (const place of TOP_BELARUS_ATTRACTIONS) {
  const values = { city: place.city, region: place.region, workingHours: place.workingHours, bestSeason: place.bestSeason, duration: place.estimatedTime };
  for (const [field, value] of Object.entries(values)) {
    if (value) assert.ok(knownTerms[field]?.has(comparableTerm(value)), `${place.id}: no translation of ${field} "${value}"`);
  }
}

// A wish in free words is searched by its meaningful words, whatever their endings are.
const answers = (wish: string, name: string) =>
  wishWordPatterns(wish).some((word) => new RegExp(word.replace("\\m", "(?<!\\p{L})"), "iu").test(name));
assert.equal(wishWordPatterns("Хочу увидеть зоопарк и поесть драников").length, 2);
assert.ok(answers("Хочу увидеть зоопарк и поесть драников", "Минский зоопарк"));
assert.ok(answers("хочу посмотреть замки", "Мирский замок"));
assert.ok(answers("Хачу паглядзець касцёлы", "Касцёл Святога Роха"));
assert.ok(answers("I want to see castles", "Mir Castle"));
assert.ok(!answers("Хочу увидеть зоопарк", "Мирский замок"));
assert.deepEqual(wishWordPatterns("хочу поехать"), []);
assert.ok(wishWordPatterns("a.*(b|c)[ (((замок)))").every((word) => new RegExp(word.replace("\\m", ""), "u")));

// A photo comes only from a public address, whatever its name, its redirects or its server say.
// The test answers for DNS and leads the requests to public addresses to a server of its own.
{
  const image = await sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  const png = { "content-type": "image/png" };
  const tooBig = Buffer.alloc(10 * 1024 * 1024 + 1);
  const visits: string[] = [];
  const photoServer = http.createServer((req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    visits.push(url.href);
    if (url.pathname === "/photo.png") return void res.writeHead(200, png).end(image);
    if (url.pathname === "/empty.png") return void res.writeHead(200, png).end();
    if (url.pathname === "/page") return void res.writeHead(200, { "content-type": "text/html" }).end("<p>");
    if (url.pathname === "/declared.png") return void res.writeHead(200, { ...png, "content-length": tooBig.length }).end(tooBig);
    if (url.pathname === "/streamed.png") { res.writeHead(200, png).write(tooBig); return void res.end(); }
    if (url.pathname === "/to") return void res.writeHead(302, { location: url.searchParams.get("url")! }).end();
    const hops = /^\/hops\/(\d+)$/.exec(url.pathname);
    if (hops) return void res.writeHead(302, { location: hops[1] === "1" ? "/photo.png" : `/hops/${Number(hops[1]) - 1}` }).end();
    // Any other address gives no answer: a download without a limit of its own ends here with another error.
    setTimeout(() => res.destroy(), 5_000).unref();
  }).listen(0, "127.0.0.1");
  await new Promise((done) => photoServer.once("listening", done));
  const serverPort = (photoServer.address() as AddressInfo).port;

  const PUBLIC = "8.8.8.8";
  const names: Record<string, string[]> = {
    "photos.test": [PUBLIC],
    "inner.test": ["127.0.0.1"],
    "mixed.test": [PUBLIC, "10.0.0.5"],
    "nowhere.test": [],
  };
  const real = { lookup: dns.lookup, request: http.request };
  const dialled: string[] = [];
  const timeouts: number[] = [];
  let lookups = 0;
  Object.assign(dns, {
    lookup: async (name: string) => {
      lookups += 1;
      // A name that answers with another address the second time: only the checked one may be used.
      const addresses = name === "turning.test" ? [lookups === 1 ? PUBLIC : "127.0.0.1"] : names[name] ?? [name];
      return addresses.map((address) => ({ address, family: 4 }));
    },
  });
  Object.assign(http, {
    request: (options: http.RequestOptions, answered: (response: http.IncomingMessage) => void) => {
      dialled.push(options.hostname!);
      const request = real.request({ ...options, ...(options.hostname === PUBLIC ? { hostname: "127.0.0.1", port: serverPort } : {}) }, answered);
      const setTimeout = request.setTimeout.bind(request);
      return Object.assign(request, {
        setTimeout: (limit: number, stop: () => void) => { timeouts.push(limit); return setTimeout(Math.min(limit, 300), stop); },
      });
    },
  });
  syncBuiltinESMExports();
  const download = (address: string) => {
    lookups = 0;
    dialled.length = 0;
    visits.length = 0;
    return probeCatalogPhotoFromUrl(address);
  };
  try {
    const photo = await download("http://photos.test/photo.png");
    assert.deepEqual([photo.width, photo.height, visits], [3, 2, ["http://photos.test/photo.png"]]);
    await download("http://photos.test/hops/4");
    assert.equal(visits.length, 5, "four redirects are followed");
    await download("http://turning.test/photo.png");
    assert.deepEqual([dialled, lookups], [[PUBLIC], 1], "the connection goes to the address that was checked");

    for (const [address, reason] of [
      ["http://inner.test/photo.png", /non-public address/],
      ["http://mixed.test/photo.png", /non-public address/],
      ["http://nowhere.test/photo.png", /non-public address/],
    ] as const) {
      await assert.rejects(download(address), reason, address);
      assert.deepEqual(dialled, [], `${address}: no connection`);
    }
    for (const inner of ["http://inner.test/photo.png", `http://127.0.0.1:${serverPort}/photo.png`, "http://localhost/photo.png", "http://user:pass@photos.test/photo.png"]) {
      await assert.rejects(download(`http://photos.test/to?url=${encodeURIComponent(inner)}`), undefined, inner);
      assert.deepEqual(dialled, [PUBLIC], `a redirect to ${inner} is not followed`);
    }
    await assert.rejects(download("http://photos.test/hops/5"), /Too many image redirects/);
    assert.equal(visits.length, 5);
    await assert.rejects(download("http://photos.test/empty.png"), /Image response is empty/);
    await assert.rejects(download("http://photos.test/page"), /not an image/);
    await assert.rejects(download("http://photos.test/declared.png"), /exceeds size limit/);
    await assert.rejects(download("http://photos.test/streamed.png"), /exceeds size limit/);
    await assert.rejects(download("http://photos.test/silent.png"), /Image provider timeout/);
    assert.ok(timeouts.every((limit) => limit > 0 && limit <= 30_000), "a download has a time limit");
  } finally {
    Object.assign(dns, { lookup: real.lookup });
    Object.assign(http, { request: real.request });
    syncBuiltinESMExports();
    photoServer.closeAllConnections();
    photoServer.close();
  }
}

// A photo is approved without a person only when its title names this very place.
const photoPlace = (name: string, city: string, ...aliases: string[]) => ({ name, city, aliases });
const artMuseum = photoPlace("Национальный художественный музей", "Минск");
const sophia = photoPlace("Софийский собор в Полоцке", "Полоцк", "Saint Sophia Cathedral Polotsk");
const mir = photoPlace("Мирский замок", "Мир", "Mir Castle Complex");
const struve = photoPlace("Геодезический пункт Дуги Струве «Тупишки»", "Тупишки");
for (const [place, title, expected] of [
  [artMuseum, "Национальный художественный музей Республики Беларусь.jpg", true],
  [artMuseum, "Национальный исторический музей Республики Беларусь.jpg", false],
  [artMuseum, "Портрет Тышкевича. Национальный художественный музей Республики Беларусь.jpg", false],
  [sophia, "Saint Sophia Cathedral in Polotsk.jpg", true],
  [sophia, "Saint Sophia Cathedral in Kyiv.jpg", false],
  [sophia, "Полоцк. Спасо-Преображенская церковь.jpg", false],
  [mir, "Вид на Мирский замок 2019.jpg", true],
  [mir, "Лидский замок.jpg", false],
  [photoPlace("Национальный парк «Беловежская пуща»", "Каменюки", "Białowieża Forest"), "Białowieża Forest, Belarus.jpg", true],
  [photoPlace("Национальный парк «Беловежская пуща»", "Каменюки", "Białowieża Forest"), "Białowieża Forest, Poland.jpg", false],
  [struve, "Дуга Струве, Тупишки.jpg", true],
  [struve, "Тупишки церковь.jpg", false],
] as const) assert.equal(photoTitleNamesPlace(place, title), expected, `${place.name} <- ${title}`);
for (const entry of BELARUS_BY_CATALOG_REGISTRY) {
  const place = { name: entry.name, city: entry.city ?? null, aliases: entry.aliases };
  for (const other of BELARUS_BY_CATALOG_REGISTRY) {
    if (other === entry) continue;
    for (const title of [other.name, ...other.aliases].flatMap((label) => [label, `${label}, ${other.city ?? "Беларусь"}`])) {
      assert.equal(photoTitleNamesPlace(place, title), false, `${entry.key} <- "${title}" of ${other.key}`);
    }
  }
}
// The size counts after the picture is made as narrow as the stored copy.
const wideShot = (width: number, height: number) => isConfidentPhotoCandidate(mir, {
  catalogId: "mir", provider: "wikimedia", providerAssetId: "File:Mir.jpg", title: "Мирский замок.jpg",
  sourcePageUrl: "https://commons.wikimedia.org/wiki/File:Mir.jpg", imageUrl: "https://upload.wikimedia.org/mir.jpg",
  previewUrl: null, author: "Photographer", authorUrl: null, licenseCode: "CC BY-SA 4.0", licenseUrl: null,
  attribution: "Photographer", width, height, score: 7, rightsVerified: true,
});
assert.equal(wideShot(2400, 1350), true);
assert.equal(wideShot(3000, 1200), false, "a panorama becomes lower than the release gate allows");
assert.equal(wideShot(1200, 900), false);

console.log("Catalog contracts: all assertions passed");
