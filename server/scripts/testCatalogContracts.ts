import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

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

const seedSource = readFileSync(resolve("src/seeds/locationCatalog.ts"), "utf8");
assert.match(seedSource, /Only retire the explicitly known demo slugs/, "seed must document bounded retirement");
assert.doesNotMatch(seedSource, /WHERE\s+NOT\s*\(id\s*=\s*ANY/i, "seed must not deactivate unrelated rows");
assert.match(seedSource, /WHEN location_catalog\.photo_approved/, "seed reruns must preserve approved photo provenance");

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

const photoImporter = readFileSync(resolve("src/catalog/photos.ts"), "utf8");
assert.match(photoImporter, /hostname: resolved\.address/, "photo downloads must connect to the validated DNS address");
assert.match(photoImporter, /MAX_SOURCE_BYTES = 10 \* 1024 \* 1024/, "photo downloads must keep a bounded body size");
assert.match(photoImporter, /Image provider timeout/, "photo downloads must expose timeout degradation");
assert.match(photoImporter, /Image response is empty/, "empty photo providers must fail closed");
assert.match(photoImporter, /MAX_REDIRECTS = 4/, "photo downloads must bound redirects");

console.log("Catalog contracts: all assertions passed");
