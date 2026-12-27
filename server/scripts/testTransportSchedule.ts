/** Schedules through GET /api/transport/yandex/route with a recorded shape of the provider answers. */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";

process.env.YANDEX_RASP_API_KEY = "test-key";
const { transportRouter } = await import("../src/routes/transport.js");
const { fetchTransportBetween, formatTransportContext } = await import("../src/rag/transportContext.js");

const town = (title: string, code: string, stations = 1) => ({
  title,
  codes: { yandex_code: code },
  stations: Array.from({ length: stations }, (_, index) => ({ title: `${title} ${index}`, codes: { yandex_code: `s${index}` } })),
});
const stationsList = {
  countries: [
    { title: "Россия", regions: [
      { settlements: [town("Владимир", "c192", 9), town("Новый Борисов", "c900"), town("Борисов", "c901", 5), town("Москва", "c902")] },
      { settlements: [town("Москва", "c213", 30)] },
    ] },
    { title: "Беларусь", regions: [{ settlements: [town("Минск", "c157", 12), town("Мирный", "c501"), town("Мир", "c34303"), town("Борисов", "c502"), town("Могилёв", "c158"), town("Дзержинск", "c972")] }] },
  ],
};
const segment = (type: string, number: string, hours: number, price?: { whole: number; cents: number; currency?: string }) => ({
  thread: { title: `Рейс ${number}`, number, transport_type: type, carrier: { title: "Перевозчик" } },
  departure: "2027-05-10T08:00:00+03:00",
  arrival: `2027-05-10T${String(8 + hours).padStart(2, "0")}:00:00+03:00`,
  duration: hours * 3600,
  has_transfers: false,
  tickets_info: price ? { places: [{ currency: price.currency, price: { whole: price.whole, cents: price.cents } }] } : undefined,
});

let searches: URLSearchParams[] = [];
let stationDownloads = 0;
let isProviderDown = false;
let segments: unknown[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname !== "api.rasp.yandex.net") return realFetch(input, init);
  if (isProviderDown) return new Response("{}", { status: 500 });
  if (url.pathname.endsWith("/stations_list/")) {
    stationDownloads += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return Response.json(stationsList);
  }
  searches.push(url.searchParams);
  return Response.json({ segments });
}) as typeof fetch;

const app = express().set("trust proxy", 1).use("/api/transport", transportRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/transport/yandex/route`;
const ask = async (params: Record<string, string>) => {
  searches = [];
  const response = await realFetch(`${base}?${new URLSearchParams({ date: "2027-05-10", ...params })}`);
  return { status: response.status, body: await response.json(), search: searches[0] };
};
const corridor = (search: URLSearchParams | undefined) => search && [search.get("from"), search.get("to")];

try {
  // A failure of the provider is not an empty timetable and is not remembered as one.
  segments = [segment("train", "701Б", 3, { whole: 35, cents: 50, currency: "BYN" }), segment("bus", "15", 5)];
  isProviderDown = true;
  assert.equal((await ask({ from: "Minsk", to: "Borisov" })).status, 502);
  isProviderDown = false;

  // The wizard sends English names. Parallel requests share one download of the station list.
  const [first, second] = await Promise.all([ask({ from: "Minsk", to: "Borisov" }), ask({ from: "Могилёв", to: "Dzerzhinsk" })]);
  assert.deepEqual([first.status, second.status, stationDownloads], [200, 200, 1]);

  // Every run keeps its own duration, kind of transport and price with its currency.
  const pick = (option: Record<string, unknown>) => [option.transportType, option.durationMinutes, option.price, option.carrier];
  assert.deepEqual(first.body.options.map(pick), [
    ["train", 180, { amount: 35.5, currency: "BYN", estimated: false }, "Перевозчик"],
    ["bus", 300, null, "Перевозчик"],
  ]);

  // Exact names, Belarus first, then the larger of two namesakes abroad.
  assert.deepEqual(corridor((await ask({ from: "Минск", to: "Мир" })).search), ["c157", "c34303"]);
  assert.deepEqual(corridor((await ask({ from: "Мінск", to: "Борисов" })).search), ["c157", "c502"]);
  assert.deepEqual(corridor((await ask({ from: "Moscow", to: "Mogilev" })).search), ["c213", "c158"]);
  const unknown = await ask({ from: "Минск", to: "Мирн" });
  assert.deepEqual([unknown.status, unknown.search], [404, undefined], "a part of a name is not a town");

  // Verified station codes are used as they are; "mixed" is translated for the provider.
  const coded = await ask({ from: "Hill", to: "Forest", fromStationCode: "c972", toStationCode: "c23344", transportTypes: "mixed" });
  assert.deepEqual([...corridor(coded.search)!, coded.search!.get("transport_types")], ["c972", "c23344", "train,bus,suburban"]);

  // A price is shown in the currency of the ticket, and not at all when the currency is unknown.
  segments = [segment("train", "3", 8, { whole: 3500, cents: 0, currency: "RUB" }), segment("train", "4", 9, { whole: 90, cents: 0 })];
  const foreign = await ask({ from: "Moscow", to: "Minsk" });
  assert.deepEqual(foreign.body.options.map((option: { price: unknown }) => option.price), [
    { amount: 3500, currency: "RUB", estimated: false }, null,
  ]);
  const context = formatTransportContext([(await fetchTransportBetween("Moscow", "Minsk", "2027-05-10"))!]);
  assert.match(context, /08:00–16:00, train, 480 мин, 3500 RUB/);
  assert.doesNotMatch(context, /BYN/);

  // One visitor gets a part of the quota, and a very long name does not reach the provider.
  const from = (visitor: string, params: Record<string, string>) =>
    realFetch(`${base}?${new URLSearchParams(params)}`, { headers: { "x-forwarded-for": visitor } }).then(({ status }) => status);
  assert.equal(await from("192.0.2.1", { from: "Минск", to: "Б".repeat(200) }), 400);
  const statuses = await Promise.all(Array.from({ length: 25 }, (_, index) => from("192.0.2.2", { from: `City ${index}`, to: "Минск" })));
  assert.equal(statuses.filter((status) => status === 429).length, 5);
  assert.equal(await from("192.0.2.3", { from: "Moscow", to: "Minsk" }), 200, "another visitor is served");
  assert.equal(stationDownloads, 1, "new names need no new download");
} finally {
  server.close();
  globalThis.fetch = realFetch;
}

console.log("transport schedules: towns, own durations, currencies and provider failures passed");
