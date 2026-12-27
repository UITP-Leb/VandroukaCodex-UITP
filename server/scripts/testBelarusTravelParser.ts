import {
  cityFromAddress,
  decodeHtmlEntities,
  discoverBelarusTravelLandmarks,
  entryFeeFromPriceDetails,
  extractPrice,
  failedPagesProblem,
  hasBelarusTravelReuseNotice,
  geocodeBelarusTravelCard,
  maxFailedPercent,
  mentionsLodging,
  parseBelarusTravelLandmark,
  regionFromAddress,
  type BelarusTravelCard,
} from "../src/catalog/belarusTravel.js";
import { PRICE_TEXTS } from "./samplePriceTexts.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const fixture = `<!doctype html><html><head>
<meta property="og:title" content="Исторический центр «Мозырский замок» - Belarus.travel">
<meta property="og:description" content="Исторический центр в Мозыре знакомит посетителей с историей города и предлагает музейную экспозицию.">
<meta property="og:image" content="/media/mozyr.jpg">
<script type="application/ld+json">{"@type":"TouristAttraction","geo":{"latitude":52.0471,"longitude":29.2452}}</script>
</head><body><main>
<a href="/rubrics/museums">Музеи</a>
<h1>Исторический центр «Мозырский замок»</h1>
<div><strong>контакты:</strong><a href="https://mozyr.museum.by">mozyr.museum.by</a><a href="mailto:mozyr@example.by">mail</a><a href="tel:+375236258247">phone</a></div>
<div><strong>Адрес:</strong><ul><li>Гомельская область, Мозырский район, г.Мозырь, ул.Гора Комунаров, д.8</li></ul></div>
<p>На территории замка работает музейная экспозиция, посвящённая истории города от первого упоминания до начала XX века.</p><p>Продолжительность посещения: 2 часа.</p>
<h2>Стоимость</h2><p>для детей – 2 р. 50 коп.; для остальных посетителей – 3 р. 00 коп.; экскурсия – 10 руб.</p>
<h2>Режим работы</h2><p>вторник-воскресенье 10:00–18:00</p>
</main><footer>Перепечатка материалов возможна только с использованием активной ссылки на ресурс.</footer></body></html>`;

const card = parseBelarusTravelLandmark(fixture, "https://ru.belarus.travel/landmarks/istoricheskii-tcentr-mozyrskii-zamok", "2026-08-15T12:00:00.000Z");
assert(card.title === "Исторический центр «Мозырский замок»", "title parsing failed");
assert(card.description.includes("музейная экспозиция") && card.description.includes("истории города"), `description parsing failed: ${card.description}`);
assert(!card.description.includes("2 р. 50 коп.") && !card.description.includes("10:00"), `operational metadata leaked into description: ${card.description}`);
assert(card.city === "Мозырь", `city parsing failed: ${card.city}`);
assert(card.region === "Гомельская область", `region parsing failed: ${card.region}`);
assert(card.entryFee === 2.5, `price parsing failed: ${card.entryFee}`);
assert(card.priceDetails?.includes("2 р. 50 коп."), "price details missing");
assert(card.workingHours?.includes("10:00"), "working hours parsing failed");
assert(card.durationMinutes === 120, `duration parsing failed: ${card.durationMinutes}`);
assert(card.latitude === 52.0471 && card.longitude === 29.2452, "coordinates parsing failed");
assert(card.imageUrl === "https://ru.belarus.travel/media/mozyr.jpg", "image parsing failed");
assert(card.contactWebsite === "https://mozyr.museum.by/", `website parsing failed: ${card.contactWebsite}`);
assert(card.contactEmail === "mozyr@example.by", "email parsing failed");
assert(card.contactPhone === "+375236258247", "phone parsing failed");
assert(card.sourceTags.includes("museums"), "rubric parsing failed");
assert(hasBelarusTravelReuseNotice(fixture), "reuse notice detection failed");

const free = extractPrice("<h2>Стоимость</h2><p>Вход свободный. Посещение бесплатно.</p>");
assert(free.entryFee === 0, "free price parsing failed");
const historical = extractPrice("<p>В 1899 году был приобретён колокол стоимостью 635 руб. серебром.</p>");
assert(historical.entryFee === null, "historical price must not become current admission price");
for (const [text, entryFee] of PRICE_TEXTS) {
  assert(entryFeeFromPriceDetails(text) === entryFee, `admission fee of "${text}": ${entryFeeFromPriceDetails(text)}, expected ${entryFee}`);
}
const range = extractPrice("<p>Цена разового посещения музея составляет от 5 до 10 рублей.</p>");
assert(range.entryFee === 5, "price range minimum parsing failed");
const routePrice = extractPrice("<p>Ориентировочная стоимость на группу 6 человек: 480,00 бел. руб.</p>");
assert(routePrice.entryFee === null && routePrice.priceDetails?.includes("480,00"), `group price must stay details-only: ${routePrice.entryFee}`);
const historicalCost = extractPrice("<p>Колокол стоимостью 635 руб. был приобретён в XIX веке.</p>");
assert(historicalCost.entryFee === null, "historical 'стоимостью' must stay unknown");
assert(cityFromAddress("Минская область, Слуцкий район, г. Слуцк, ул. Ленина, 1") === "Слуцк", "city helper failed");
assert(regionFromAddress("Гродненская область, Волковысский район, аг. Подороск") === "Гродненская область", "region helper failed");

const localPhone = parseBelarusTravelLandmark(
  fixture.replace('href="tel:+375236258247">phone</a>', '>80236 25 82 47</span>'),
  "https://ru.belarus.travel/landmarks/local-phone-test",
);
assert(localPhone.contactPhone?.replace(/\s+/g, " ").startsWith("80236"), `local phone parsing failed: ${localPhone.contactPhone}`);

const lodging = parseBelarusTravelLandmark(
  fixture.replaceAll("Исторический центр «Мозырский замок»", "Гостиница «Тест»"),
  "https://ru.belarus.travel/landmarks/gostinitca-test",
);
assert(lodging.objectKind === "lodging", "lodging classification failed");

assert(
  decodeHtmlEntities("&ldquo;Новый&nbsp;за&shy;мок&rdquo; &bdquo;Вал&ldquo; О&rsquo;Рурк 30&deg; 5,6&times;4,4&thinsp;см XIX&minus;XX &Eacute;t&eacute; 10&sup2; &#171;&#xBB; R&amp;B")
    === "“Новый замок” „Вал“ О’Рурк 30° 5,6×4,4 см XIX−XX Été 10² «» R&B",
  "named and numeric character references must be decoded",
);
assert(decodeHtmlEntities("&unknown; &constructor; A&B;") === "&unknown; &constructor; A&B;", "an unknown reference must stay as it is");

console.log("PASS character references");
console.log("PASS title/description/source metadata");
console.log("PASS city/region/address parsing");
console.log("PASS current price and free-admission parsing");
console.log("PASS historical-price false-positive guard");
console.log("PASS hours/contacts/photo/coordinates parsing");
const realShape = `<!doctype html><html><head>
<meta property="og:title" content="Гостинично-ресторанный комплекс &quot;Юбилейный&quot; - Belarus.travel">
<meta property="og:description" content="Гостинично-ресторанный комплекс &quot;Юбилейный&quot;">
<meta property="og:image" content="https://cdn.belarus.travel/hotel.jpg">
</head><body><main>
<a href="/rubrics/deal-tourism">Деловой туризм</a>
<h1>Гостинично-ресторанный комплекс "Юбилейный"</h1>
<div><strong>контакты:</strong><a href="https://ubileynaya.com/">site</a><a href="mailto:u.hotel@mail.ru">mail</a></div>
<div><strong>Адрес:</strong><ul><li>Могилевская область, Бобруйский район, г. Бобруйск, ул.50 лет ВЛКСМ, 26</li></ul></div>
<p>Гостинично-ресторанный комплекс впервые открыл свои двери туристам в 1983 году и продолжает работать как объект размещения в Бобруйске.</p>
<p>К услугам гостей 113 номеров разных категорий, ресторан и дополнительные услуги для путешественников.</p>
</main><footer>© 2016-2026 Национальное агентство по туризму. Перепечатка материалов возможна только с использованием активной ссылки на ресурс.</footer></body></html>`;
const realHotel = parseBelarusTravelLandmark(realShape, "https://ru.belarus.travel/landmarks/gostinichno-restorannyi-kompleks-iubileinyi-bobruisk");
assert(realHotel.title.endsWith('"Юбилейный"'), `closing title quote lost: ${realHotel.title}`);
assert(realHotel.objectKind === "lodging", `hotel complex classification failed: ${realHotel.objectKind}`);
assert(!realHotel.description.includes("Перепечатка материалов"), "source boilerplate leaked into description");

const gastro = parseBelarusTravelLandmark(
  fixture.replace('<a href="/rubrics/museums">Музеи</a>', '<a href="/rubrics/gastronomic">Гастрономический туризм</a>')
    .replaceAll("Исторический центр «Мозырский замок»", "Харчевня «Сваякі»"),
  "https://ru.belarus.travel/landmarks/harchevnya-svayak",
);
assert(gastro.category === "food", `gastronomic rubric must map to food: ${gastro.category}`);

const sport = parseBelarusTravelLandmark(
  fixture.replace('<a href="/rubrics/museums">Музеи</a>', '<a href="/rubrics/sport">Спорт</a>')
    .replaceAll("Исторический центр «Мозырский замок»", "Физкультурно-оздоровительный комплекс «Техас»"),
  "https://ru.belarus.travel/landmarks/fok-texas",
);
assert(sport.category === "entertainment", `sport rubric must map to entertainment: ${sport.category}`);

// Short Cyrillic words and labels end where the word ends.
const titled = (title: string, text = "На территории замка работает музейная экспозиция") => parseBelarusTravelLandmark(
  fixture.replaceAll("Исторический центр «Мозырский замок»", title).replace("На территории замка работает музейная экспозиция", text),
  "https://ru.belarus.travel/landmarks/titled",
);
for (const [title, category] of [
  ["Бар «Огонёк»", "food"], ["ФОК «Старт»", "entertainment"], ["Лес у деревни Проба", "nature"],
  ["Дворец Радзивилла Барбары", "culture"], ["Лестница в парк", "culture"],
] as const) assert(titled(title).category === category, `category of "${title}": ${titled(title).category}`);
assert(titled("Костёл", "За костёлом начинается лес, на первом этаже был бар, рядом").category === "culture", "a word of the text must not set the category");
const prose = "Вход в замок украшен гербом рода, а сайт раскопок на р. Припять открыт для гостей круглый год без перерыва на обед.";
const withServiceLines = parseBelarusTravelLandmark(
  fixture.replace("<h2>Стоимость</h2>", [
    "Адрес: Гомельская область, г. Мозырь, ул. Гора Комунаров, 8, вход со двора",
    "Телефон +375 236 25 82 47, звоните заранее, чтобы договориться о визите",
    "Стоимость посещения для групп: по предварительной договорённости с музеем",
    "Музей открыт для посетителей вт, ср, чт и в другие дни по предварительной записи",
    prose,
  ].map((line) => `<p>${line}</p>`).join("") + "<h2>Стоимость</h2>"),
  "https://ru.belarus.travel/landmarks/service-lines",
);
assert(withServiceLines.description.includes(prose), `a sentence was taken for a contact line: ${withServiceLines.description}`);
for (const line of ["Адрес:", "Телефон +375", "Стоимость посещения", "вт, ср, чт"]) {
  assert(!withServiceLines.description.includes(line), `"${line}" leaked into description`);
}

// The kind comes from the title and the tags; a hotel next to a castle is only mentioned for a check.
const castleWithHotel = titled("Любчанский замок", "Рядом с замком есть гостиница, а на территории замка работает музейная экспозиция");
assert(castleWithHotel.objectKind === "attraction" && mentionsLodging(castleWithHotel), "a castle with a hotel next to it is an attraction");
assert(!mentionsLodging(card) && !mentionsLodging(lodging), "nothing to check");
assert(titled("Braslaw Lakes Hotel").objectKind === "lodging", "a hotel with a Latin name is lodging");

const culturalRoute = parseBelarusTravelLandmark(
  fixture.replace('<a href="/rubrics/museums">Музеи</a>', '<a href="/rubrics/cultural">Культура</a>')
    .replaceAll("Исторический центр «Мозырский замок»", "Дом купчихи Кацнельсон")
    .replace("На территории замка работает музейная экспозиция", "Этот особняк давно стал частью экскурсионных маршрутов"),
  "https://ru.belarus.travel/landmarks/dom-kupchihi-kacnelson-v-bobruyske",
);
assert(culturalRoute.category === "culture", `word маршрут must not force entertainment: ${culturalRoute.category}`);

const fakeHours = parseBelarusTravelLandmark(
  fixture.replace("<h2>Режим работы</h2><p>вторник-воскресенье 10:00–18:00</p>", "<p>Заведение работает под управлением частного предприятия и сохраняет традиции.</p>"),
  "https://ru.belarus.travel/landmarks/fake-hours",
);
assert(fakeHours.workingHours === null, `non-schedule sentence became working hours: ${fakeHours.workingHours}`);

const noContacts = parseBelarusTravelLandmark(
  fixture.replace(/<div><strong>контакты:<\/strong>[\s\S]*?<\/div>/, '<a href="https://www.belarustourism.by/guides/">generic guide</a>'),
  "https://ru.belarus.travel/landmarks/no-contacts",
);
assert(noContacts.contactWebsite === null && noContacts.contactEmail === null, "generic navigation contact leaked into card");

const duplicateAddress = parseBelarusTravelLandmark(
  fixture.replace("Гомельская область, Мозырский район, г.Мозырь, ул.Гора Комунаров, д.8", "Брестская область, Брестская область, г. Брест, ул. Пушкинская, 5"),
  "https://ru.belarus.travel/landmarks/duplicate-address",
);
assert(duplicateAddress.address === "Брестская область, г. Брест, ул. Пушкинская, 5", `duplicate address segments not removed: ${duplicateAddress.address}`);

const semanticDuplicateAddress = parseBelarusTravelLandmark(
  fixture.replace("Гомельская область, Мозырский район, г.Мозырь, ул.Гора Комунаров, д.8", "Гомельская область, г. Гомель, Гомель, Советская ул., 63/4"),
  "https://ru.belarus.travel/landmarks/semantic-duplicate-address",
);
assert(semanticDuplicateAddress.address === "Гомельская область, г. Гомель, Советская ул., 63/4", `semantic duplicate locality not removed: ${semanticDuplicateAddress.address}`);

const narrativeLocality = parseBelarusTravelLandmark(
  fixture
    .replace("Гомельская область, Мозырский район, г.Мозырь, ул.Гора Комунаров, д.8", "Минская область, Узденский район, Слободской сельсовет, 3")
    .replace("На территории замка работает музейная экспозиция", "Комплекс находится возле деревни Слобода и окружён хвойным лесом"),
  "https://ru.belarus.travel/landmarks/narrative-locality",
);
assert(narrativeLocality.city === "Слобода", `narrative rural locality not recovered: ${narrativeLocality.city}`);

console.log("PASS real-site title/lodging/category/cleanup regression cases");

const addressedCard = parseBelarusTravelLandmark(
  fixture
    .replaceAll("Исторический центр «Мозырский замок»", "Охотничий комплекс «Охотник у дуба»")
    .replace("Гомельская область, Мозырский район, г.Мозырь, ул.Гора Комунаров, д.8", "Минская область, Минский район, Горанский сельсовет, 26")
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, ""),
  "https://ru.belarus.travel/landmarks/ohotnichiy-kompleks-ohotnik-u-duba",
);
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => new Response(JSON.stringify([{
  lat: "53.8892876", lon: "28.0341956",
  display_name: "Охотничий комплекс Охотник у дуба, Минск, Беларусь",
  address: { city: "Минск", state: "Минская область" },
}]), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
const rejectedWrongAddress = await geocodeBelarusTravelCard(addressedCard, { provider: "nominatim", baseUrl: "https://nominatim.test" });
assert(rejectedWrongAddress.latitude === null && rejectedWrongAddress.longitude === null, "mismatched addressed geocode candidate must be rejected");

globalThis.fetch = (async () => new Response(JSON.stringify([{
  lat: "53.913317", lon: "27.209269",
  display_name: "Горанский сельсовет, 26, Минский район, Минская область, Беларусь",
  address: { municipality: "Горанский сельсовет", house_number: "26", state: "Минская область" },
}]), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
const acceptedMatchingAddress = await geocodeBelarusTravelCard(addressedCard, { provider: "nominatim", baseUrl: "https://nominatim.test" });
assert(acceptedMatchingAddress.latitude === 53.913317 && acceptedMatchingAddress.longitude === 27.209269, "matching rural address geocode candidate must be accepted");
globalThis.fetch = originalFetch;

const urbanCard = parseBelarusTravelLandmark(
  fixture
    .replaceAll("Исторический центр «Мозырский замок»", "Физкультурно-оздоровительный комплекс «Техас»")
    .replace("Гомельская область, Мозырский район, г.Мозырь, ул.Гора Комунаров, д.8", "Могилевская область, г. Бобруйск, ул. Сикорского, 11/1")
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, ""),
  "https://ru.belarus.travel/landmarks/fizkulturno-ozdorovitelnyi-kompleks-tekhas",
);
let structuredSeen = false;
globalThis.fetch = (async (input) => {
  const url = String(input);
  if (url.includes("street=")) structuredSeen = true;
  return new Response(JSON.stringify([{
    lat: "53.199643", lon: "29.222798",
    name: "Физкультурно-оздоровительный комплекс Техас",
    display_name: "Физкультурно-оздоровительный комплекс Техас, улица Сикорского, Бобруйск, Могилевская область, Беларусь",
    address: { city: "Бобруйск", road: "улица Сикорского", state: "Могилевская область" },
  }]), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;
const acceptedNamedUrban = await geocodeBelarusTravelCard(urbanCard, { provider: "nominatim", baseUrl: "https://nominatim.test" });
assert(structuredSeen, "structured Nominatim lookup must be tried for street addresses");
assert(acceptedNamedUrban.latitude === 53.199643 && acceptedNamedUrban.longitude === 29.222798, "named POI on matching street/city should be accepted even when OSM omits house_number");
globalThis.fetch = originalFetch;

const mapUrlCard = parseBelarusTravelLandmark(
  fixture
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '<iframe src="https://maps.example.test/?q=53.199643,29.222798"></iframe>'),
  "https://ru.belarus.travel/landmarks/map-url-test",
);
assert(mapUrlCard.latitude === 53.199643 && mapUrlCard.longitude === 29.222798, "embedded map URL coordinates must be parsed before external geocoding");

const entityCleanup = parseBelarusTravelLandmark(
  fixture.replace("На территории замка работает музейная экспозиция", "&bull; Первый пункт меню &bull; Второй пункт меню")
    .replace("</main>", "<p>Адрес для обратной связи: info@belarustourism.by</p></main>"),
  "https://ru.belarus.travel/landmarks/entity-cleanup",
);
assert(!entityCleanup.description.includes("&bull;") && entityCleanup.description.includes("•"), "HTML bullet entity must be decoded");
assert(!entityCleanup.description.includes("info@belarustourism.by"), "generic feedback email must not leak into description");

console.log("PASS strict addressed geocoding and description entity cleanup");
console.log("PASS structured urban geocoding and embedded map coordinates");

let geoapifyStructuredSeen = false;
let geoapifyAddressOnlySeen = false;
let geoapifyStructuredCalls = 0;
globalThis.fetch = (async (input) => {
  geoapifyStructuredCalls += 1;
  const url = String(input);
  if (url.includes("api.geoapify.test") && url.includes("street=") && url.includes("apiKey=test-key")) {
    geoapifyStructuredSeen = true;
    if (!url.includes("name=")) geoapifyAddressOnlySeen = true;
  }
  return new Response(JSON.stringify({ results: [{
    lat: 53.199643, lon: 29.222798,
    name: "Физкультурно-оздоровительный комплекс Техас",
    formatted: "Физкультурно-оздоровительный комплекс Техас, улица Сикорского 11/1, Бобруйск, Могилевская область, Беларусь",
    country_code: "by", city: "Бобруйск", state: "Могилевская область", street: "улица Сикорского", housenumber: "11/1",
    result_type: "amenity", rank: { confidence: 0.99, match_type: "full_match" },
  }] }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;
const geoapifyUrban = await geocodeBelarusTravelCard(urbanCard, {
  provider: "geoapify", apiKey: "test-key", geoapifyBaseUrl: "https://api.geoapify.test",
});
assert(geoapifyStructuredSeen, "Geoapify structured address lookup was not attempted");
assert(geoapifyAddressOnlySeen, "Geoapify structured lookup must not require an attraction name");
assert(geoapifyUrban.latitude === 53.199643 && geoapifyUrban.longitude === 29.222798, "Geoapify exact address was not accepted");
assert(geoapifyUrban.geocodingSource === "geoapify", `Geoapify source was not persisted: ${geoapifyUrban.geocodingSource}`);
assert(geoapifyStructuredCalls === 1, `Geoapify must stop after the first accepted bulk-geocoding result; calls=${geoapifyStructuredCalls}`);
globalThis.fetch = originalFetch;

let namedPoiFallbackSeen = false;
globalThis.fetch = (async (input) => {
  const url = String(input);
  if (url.includes("text=") && (url.includes("%D0%A2%D0%B5%D1%85%D0%B0%D1%81") || url.toLowerCase().includes("texas"))) {
    namedPoiFallbackSeen = true;
    return new Response(JSON.stringify({ results: [{
      lat: 53.199643, lon: 29.222798,
      name: "Техас",
      formatted: "Техас, Бобруйск, Могилевская область, Беларусь",
      country_code: "by", city: "Бобруйск", state: "Могилевская область",
      result_type: "amenity", rank: { confidence: 0.92, match_type: "full_match" },
    }] }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;
const geoapifyNamedPoi = await geocodeBelarusTravelCard(urbanCard, {
  provider: "geoapify", apiKey: "test-key", geoapifyBaseUrl: "https://api.geoapify.test",
});
assert(namedPoiFallbackSeen, "Geoapify named POI fallback was not attempted after address misses");
assert(geoapifyNamedPoi.latitude === 53.199643 && geoapifyNamedPoi.longitude === 29.222798, "strong named POI fallback was not accepted");
globalThis.fetch = originalFetch;

const titleLocalityGuardCard = parseBelarusTravelLandmark(
  fixture
    .replaceAll("Исторический центр «Мозырский замок»", "Водяная мельница в Староельне")
    .replace("Гомельская область, Мозырский район, г.Мозырь, ул.Гора Комунаров, д.8", "Гродненская область, Гродненский район, Подлабенский сельсовет")
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, ""),
  "https://ru.belarus.travel/landmarks/vodyanaya-melnica-v-staroelne",
);
globalThis.fetch = (async () => new Response(JSON.stringify({ results: [{
  lat: 53.7059719, lon: 23.8413302,
  name: "Водяная мельница",
  formatted: "Водяная мельница, Гродно, Гродненская область, Беларусь",
  country_code: "by", city: "Гродно", state: "Гродненская область",
  result_type: "amenity", rank: { confidence: 0.95, match_type: "full_match" },
}] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
const titleLocalityRejected = await geocodeBelarusTravelCard(titleLocalityGuardCard, {
  provider: "geoapify", apiKey: "test-key", geoapifyBaseUrl: "https://api.geoapify.test",
});
assert(titleLocalityRejected.latitude === null && titleLocalityRejected.longitude === null, "title locality mismatch must reject a wrong same-name POI in another locality");
globalThis.fetch = originalFetch;

// An address without a house leads to the place itself or to nothing, never to the centre of its town.
const withoutHouse = (title: string, address = "Гродненская область, г. Слоним") => parseBelarusTravelLandmark(
  fixture.replaceAll("Исторический центр «Мозырский замок»", title)
    .replace("Гомельская область, Мозырский район, г.Мозырь, ул.Гора Комунаров, д.8", address)
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, ""),
  "https://ru.belarus.travel/landmarks/without-house",
);
const slonim = { country_code: "by", city: "Слоним", state: "Гродненская область", county: "Слонимский район" };
const slonimRows = [
  { ...slonim, lat: 53.0869, lon: 25.3163, name: "Слоним", formatted: "Слоним, Слонимский район, Гродненская область, Беларусь", result_type: "city" },
  { ...slonim, lat: 53.0925, lon: 25.317, name: "Костёл Святого Андрея", formatted: "Костёл Святого Андрея, Слоним, Гродненская область, Беларусь", result_type: "amenity" },
  { ...slonim, lat: 53.0901, lon: 25.3207, name: "Слонимский районный краеведческий музей", formatted: "Слонимский районный краеведческий музей, Слоним, Гродненская область, Беларусь", result_type: "amenity" },
  { ...slonim, lat: 53.0911, lon: 25.3188, street: "улица Оперная", formatted: "улица Оперная, Слоним, Гродненская область, Беларусь", result_type: "street" },
  { ...slonim, lat: 53.0881, lon: 25.3122, name: "Парковая улица", street: "Парковая улица", formatted: "Парковая улица, Слоним, Гродненская область, Беларусь", result_type: "street" },
  { ...slonim, lat: 53.0871, lon: 25.3111, name: "Братская могила", formatted: "Братская могила, Слоним, Гродненская область, Беларусь", result_type: "amenity" },
];
const originalSetTimeout = globalThis.setTimeout;
const pointOf = async (found: BelarusTravelCard, provider: "geoapify" | "nominatim") => {
  // The pause between two requests is for the real service.
  globalThis.setTimeout = ((run: () => void, ms = 0) => originalSetTimeout(run, ms > 5_000 ? ms : 0)) as typeof setTimeout;
  globalThis.fetch = (async () => {
    return Response.json(provider === "geoapify" ? { results: slonimRows } : slonimRows.map((row) => ({
      lat: String(row.lat), lon: String(row.lon), name: (row as { name?: string }).name, display_name: row.formatted,
      type: row.result_type === "city" ? "administrative" : row.result_type, addresstype: row.result_type,
      address: { city: row.city, state: row.state, county: row.county, ...("street" in row ? { road: row.street } : {}) },
    })));
  }) as typeof fetch;
  try {
    const result = await geocodeBelarusTravelCard(found, { provider, apiKey: "test-key", geoapifyBaseUrl: "https://api.geoapify.test", baseUrl: "https://nominatim.test" });
    return result.latitude == null ? null : [result.latitude, result.longitude];
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.fetch = originalFetch;
  }
};
for (const provider of ["geoapify", "nominatim"] as const) {
  for (const [title, address, expected] of [
    ["Костёл Святого Андрея", undefined, [53.0925, 25.317]],
    ["Слонимский краеведческий музей", undefined, [53.0901, 25.3207]],
    ["Синагога", undefined, null],
    ["Костёл Непорочного Зачатия", undefined, null],
    ["Канал Огинского в Слониме", undefined, null],
    ["Слонимская ГЭС", undefined, null],
    ["Парк в Слониме", undefined, null],
    ["Музей Янки Купалы", "Гродненская область, г. Слоним, ул. Янки Купалы", null],
    ["Старая мельница", "Гродненская область, г. Слоним, ул. Гродненская", null],
    ["Братская могила советских воинов", undefined, null],
    ["Город Слоним", undefined, [53.0869, 25.3163]],
    ["Старый дом", "Гродненская область, г. Слоним, ул. Оперная", [53.0911, 25.3188]],
  ] as const) {
    const found = await pointOf(withoutHouse(title, address), provider);
    assert(JSON.stringify(found) === JSON.stringify(expected), `${provider}: point of "${title}" is ${JSON.stringify(found)}`);
  }
  const located = await pointOf({ ...withoutHouse("Канал Огинского"), latitude: 53.1, longitude: 25.3, city: null }, provider);
  assert(JSON.stringify(located) === "[53.1,25.3]", `${provider}: a point of the source stays: ${JSON.stringify(located)}`);
}

// Parts taken by offset and limit cover the whole source once, whatever the order of its sitemaps is.
const sitemapPages = ["m", "z", "b", "x", "a", "k", "c", "y", "d", "l"].flatMap((letter) => [`${letter}2`, `${letter}1`]);
const crawledPages = ["w9", "a9", "e9"];
const site = "https://travel.test";
const xmlOf = (tag: string, urls: string[]) => `<${tag}>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</${tag}>`;
const pages: Record<string, string> = {
  "/robots.txt": `User-agent: *\nSitemap: ${site}/sitemap.xml`,
  "/sitemap.xml": xmlOf("sitemapindex", [`${site}/sitemap-2.xml`, `${site}/sitemap-1.xml`]),
  "/sitemap-1.xml": xmlOf("urlset", sitemapPages.slice(0, 8).map((slug) => `${site}/landmarks/${slug}`)),
  "/sitemap-2.xml": xmlOf("urlset", sitemapPages.slice(8).map((slug) => `${site}/landmarks/${slug}`)),
  "/": crawledPages.map((slug) => `<a href="/landmarks/${slug}">${slug}</a>`).join(""),
};
globalThis.setTimeout = ((run: () => void, ms = 0) => originalSetTimeout(run, ms > 5_000 ? ms : 0)) as typeof setTimeout;
globalThis.fetch = (async (input) => {
  const text = pages[new URL(String(input)).pathname];
  return new Response(text ?? "", { status: text == null ? 404 : 200 });
}) as typeof fetch;
const partOf = async (offset: number, limit: number) =>
  (await discoverBelarusTravelLandmarks({ baseUrl: site, limit: offset + limit })).urls.slice(offset, offset + limit).map((url) => url.split("/").at(-1)!);
const collected = [...await partOf(0, 5), ...await partOf(5, 14), ...await partOf(19, 4)];
globalThis.setTimeout = originalSetTimeout;
globalThis.fetch = originalFetch;
assert(
  JSON.stringify(collected) === JSON.stringify([...sitemapPages.sort(), ...crawledPages]),
  `parts by offset must neither repeat nor skip a page: ${collected.join(" ")}`,
);

assert(failedPagesProblem(100, 10, 10) === null, "failed pages within the limit");
assert(failedPagesProblem(15, 12, 10)?.includes("12 of 15"), "too many failed pages");
assert(failedPagesProblem(3, 3, 100) !== null, "a run without a single page is never complete");
assert(maxFailedPercent([]) === 10 && maxFailedPercent(["--max-failed=25"]) === 25 && maxFailedPercent(["--max-failed=x"]) === 10, "failed share option");

const placeholderImage = parseBelarusTravelLandmark(
  fixture.replace('<meta property="og:image" content="/media/mozyr.jpg">', '<meta property="og:image" content="https://cdn.belarus.travel/Files/">'),
  "https://ru.belarus.travel/landmarks/image-placeholder-test",
);
assert(placeholderImage.imageUrl === null, `CDN directory placeholder must not become an image URL: ${placeholderImage.imageUrl}`);

console.log("PASS Geoapify clean structured address fallback + short-circuit");
console.log("PASS Geoapify named POI fallback");
console.log("PASS semantic address dedupe and narrative locality recovery");
console.log("PASS title-locality mismatch guard");
console.log("PASS no settlement centre as the point of a place");
console.log("PASS invalid CDN image placeholder rejection");
console.log("13/13 Belarus.travel parser checks passed");

