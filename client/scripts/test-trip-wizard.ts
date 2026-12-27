/** The answers of the trip wizard: where the trip starts, what it visits and on which day. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import type { TFunction } from "i18next";
import { catalogCategoryLabel, fetchCatalogSuggestionsForPreferences } from "../src/lib/catalogLocations";
import { departureCity, departureLabel } from "../src/lib/departureLabel";
import { orderPlacesFromDeparture } from "../src/lib/routeGeo";
import { buildOriginStop, resolveDepartureCoordinates } from "../src/lib/routeLegRouting";
import { tripDayDate } from "../src/lib/tripTravelDates";
import { DEFAULT_DEPARTURE } from "../src/onboarding/onboardingTypes";
import type { AppLocale } from "../src/i18n/locales";
import type { CatalogLocation } from "../src/types/tripLocationsCatalog";
import { mapYandexSearchResponse } from "../src/server/yandexTransport/yandexTransportMapper";

const MINSK: [number, number] = [53.9006, 27.559];

// The default start is Minsk, with or without coordinates, named in the language of the reader.
const zh = ((key: string) => (key === "onboarding.departureDefault" ? "明斯克，白俄罗斯" : key)) as unknown as TFunction;
assert.deepEqual(resolveDepartureCoordinates(DEFAULT_DEPARTURE), MINSK);
assert.deepEqual(resolveDepartureCoordinates({ label: "Minsk, Belarus", source: "default" }), MINSK);
assert.deepEqual(resolveDepartureCoordinates({ label: "Мінск", source: "manual" }), MINSK);
assert.equal(departureLabel(DEFAULT_DEPARTURE, zh), "明斯克，白俄罗斯");
assert.equal(departureCity(DEFAULT_DEPARTURE, zh), "明斯克");
assert.equal(departureLabel({ label: "Гродно, Беларусь", city: "Гродно", source: "geocode" }, zh), "Гродно, Беларусь");
assert.equal(departureCity({ label: "Гродно, Беларусь", city: "Гродно", source: "geocode" }, zh), "Гродно");

// A place that was not found has no point, and no leg starts from another town instead.
const unknown = { label: "Гомелль", city: "Гомелль", source: "manual" };
assert.equal(resolveDepartureCoordinates(unknown), null);
assert.equal(buildOriginStop(unknown, "Start"), null);
assert.deepEqual(buildOriginStop({ ...unknown, lat: 52.4, lng: 31 }, "Start")?.coordinates, [52.4, 31]);

// The nearest places come first, the wished ones keep their seats, and nothing is lost.
const place = (id: string, lat: number, lng: number) => ({ id, coordinates: [lat, lng] as [number, number] });
const places = [place("brest", 52.1, 23.7), place("near", 53.9, 27.6), place("mir", 53.45, 26.47), place("grodno", 53.67, 23.81)];
const ids = (list: Array<{ id: string }>) => list.map(({ id }) => id);
const nearest = orderPlacesFromDeparture(places, MINSK, 2);
assert.deepEqual(ids(nearest.route), ["near", "mir"]);
assert.deepEqual(ids(nearest.recommended), ["grodno", "brest"]);
const wished = orderPlacesFromDeparture(places, MINSK, 2, ["brest"]);
assert.deepEqual(ids(wished.route), ["near", "brest"]);
const fromNowhere = orderPlacesFromDeparture(places, null, 2);
assert.deepEqual(ids(fromNowhere.route), ["brest", "grodno"]);
assert.deepEqual(ids(fromNowhere.recommended), ["near", "mir"]);
assert.deepEqual(orderPlacesFromDeparture([], MINSK, 5), { route: [], recommended: [] });

// A trip day is the same date in every time zone and never comes after the return.
const zone = process.env.TZ;
for (const timeZone of ["Europe/Minsk", "UTC", "America/New_York"]) {
  process.env.TZ = timeZone;
  assert.equal(tripDayDate("2027-05-10", 1), "2027-05-10", timeZone);
  assert.equal(tripDayDate("2027-05-31", 2, "2027-06-02"), "2027-06-01", timeZone);
  assert.equal(tripDayDate("2027-05-10", 10, "2027-05-12"), "2027-05-12", timeZone);
}
if (zone === undefined) delete process.env.TZ;
else process.env.TZ = zone;
assert.equal(tripDayDate("", 1), "");

// A ticket keeps its own currency; an amount without one is not a price.
const [rub, unpriced] = mapYandexSearchResponse({
  segments: [
    { departure: "2027-05-10T08:00:00+03:00", duration: 3600, tickets_info: { places: [{ price: { whole: 3500, cents: 5 }, currency: "RUB" }] } },
    { departure: "2027-05-10T09:00:00+03:00", duration: 5400, tickets_info: { places: [{ price: { whole: 20 } }] } },
  ],
});
assert.deepEqual([rub!.price, rub!.durationMinutes], [{ amount: 3500.05, currency: "RUB", estimated: false }, 60]);
assert.deepEqual([unpriced!.price, unpriced!.durationMinutes], [null, 90]);

// The wish is sent as a wish, and only a start inside Belarus sorts the catalog by distance.
let requests: URLSearchParams[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const { searchParams } = new URL(String(input), "http://qa.invalid");
  requests.push(searchParams);
  const id = searchParams.has("wish") ? "zoo" : "church";
  return Response.json({ items: [{ id, name: id, coordinates: MINSK }] });
}) as typeof fetch;
const suggestions = await fetchCatalogSuggestionsForPreferences(["culture"], " хочу в зоопарк ", 24, { lat: 53.9, lng: 27.56 });
assert.deepEqual([ids(suggestions.places), suggestions.wishedIds], [["zoo", "church"], ["zoo"]]);
assert.deepEqual(requests.map((params) => params.get("wish")).filter(Boolean), ["хочу в зоопарк"]);
assert.ok(requests.every((params) => params.get("nearLat") === "53.9" && params.get("sort") === "recommended"));
for (const start of [{ lat: 55.75, lng: 37.62 }, undefined]) {
  requests = [];
  await fetchCatalogSuggestionsForPreferences(["culture"], "", 24, start);
  assert.ok(requests.length > 0 && requests.every((params) => !params.has("nearLat") && !params.has("sort")));
}

// A card names the kind of the place in the language of the page, a rare kind by its main category.
Object.assign(globalThis, { require: createRequire(new URL("../src/i18n/messages.ts", import.meta.url)) });
const { default: i18n, changeAppLanguage } = await import("../src/i18n/config");
const cardLabels = async (language: AppLocale) => {
  await changeAppLanguage(language);
  return [["culture", "castle"], ["culture", "memorial"], ["nature", "Национальный парк"], ["food", undefined], ["culture", "ОБРАЗОВАТЕЛЬНЫЙ"]]
    .map(([category, sourceCategory]) => catalogCategoryLabel({ category, sourceCategory } as CatalogLocation, i18n.t));
};
assert.deepEqual(await cardLabels("ru"), ["Замки", "Культура", "Природа", "Еда", "Культура"]);
assert.deepEqual(await cardLabels("be"), ["Замкі", "Культура", "Прырода", "Ежа", "Культура"]);
assert.deepEqual(await cardLabels("zh"), ["城堡", "文化", "自然", "美食", "文化"]);

console.log("trip wizard passed: start, order of places, days, prices, wishes and card labels");
