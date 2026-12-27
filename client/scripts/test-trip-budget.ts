/** Budget amounts, the currency of an estimate, the first load of a budget, payments kept on the server and Excel files. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { QueryClient } from "@tanstack/react-query";
import excelJs from "exceljs";
import { createStore } from "zustand/vanilla";
import { tripEstimate } from "../src/hooks/useTripEstimateSummary";
import { prefetchTripWorkspaceSections, tripQueryKeys } from "../src/lib/tripQueryKeys";
import { createPlanSlice } from "../src/store/trips/planSlice";
import type { TripsState } from "../src/store/trips/state";
import type { Trip, TripBooking } from "../src/types/trip";
import { createEmptyBudget, formatBudgetAmount } from "../src/types/tripBudget";
import { formatCurrency } from "../src/lib/utils";
import { numberLocale } from "../src/i18n/locales";

// A negative amount keeps its sign in every currency.
assert.equal(formatBudgetAmount(200, "BYN", "en"), "200 BYN");
assert.equal(formatBudgetAmount(-200, "BYN", "en"), "-200 BYN");
assert.equal(formatBudgetAmount(-20.5, "USD", "en"), "-$20.50");
assert.equal(formatBudgetAmount(-20, "EUR", "en"), "-€20");
assert.equal(createEmptyBudget().currency, "BYN");

// Cyrillic names of roubles belong to Russian and Belarusian texts.
assert.deepEqual(["ru", "be", "en", "zh"].map((locale) => formatCurrency(120, "BYN", locale)), ["120 р.", "120 р.", "120 BYN", "120 BYN"]);
assert.deepEqual(["ru", "en"].map((locale) => formatCurrency(120, "RUB", locale)), ["120 руб.", "120 RUB"]);
assert.equal(formatCurrency(1250.5, "BYN", "en"), "1,250.50 BYN");
assert.equal(formatCurrency(120, "EUR", "en"), "€120");

// Chromium has no Belarusian numbers, so they are written as the Russian ones.
assert.deepEqual(["ru", "be", "be-BY", "en", "zh"].map(numberLocale), ["ru-BY", "ru-BY", "ru-BY", "en-US", "zh-CN"]);

// The plan of a trip is in its currency, the estimate of a route is in BYN.
const trip = (extra: Partial<Trip>) => ({ id: "trip", totalBudget: 900, bookings: [], ...extra }) as unknown as Trip;
assert.deepEqual(tripEstimate(trip({ currency: "USD" })), { total: 900, currency: "USD" });
assert.deepEqual(tripEstimate(trip({ currency: undefined })), { total: 900, currency: "BYN" });
assert.deepEqual(
  tripEstimate(trip({ currency: "USD", route: { budget: { total: 1200 } } as Trip["route"] })),
  { total: 1200, currency: "BYN" },
);

const store = createStore<TripsState>()(
  (set, get) => ({ trips: [trip({})], ...createPlanSlice(set, get) }) as unknown as TripsState,
);
const shown = () => store.getState().trips[0]!.bookings.map((booking) => `${booking.id} ${booking.title} ${booking.status}`);
const payment: TripBooking = {
  id: "local", type: "other", category: "food", title: "Lunch", amount: 25, currency: "BYN",
  paidBy: "user", splitWith: ["user"], status: "confirmed", details: { kind: "payment" }, createdAt: "2026-12-26T10:00:00.000Z",
};
const saved = { ...payment, id: "saved", created_at: payment.createdAt, updated_at: payment.createdAt };

const requests: string[] = [];
const sentIds: string[] = [];
let answer: { status: number; body?: unknown } = { status: 500 };
let network: Promise<unknown> = Promise.resolve();
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  requests.push(`${init?.method ?? "GET"} ${new URL(String(url), "http://localhost").pathname.replace(/^.*\/trips\//, "/trips/")}`);
  if (init?.method === "POST" && String(url).endsWith("/bookings")) sentIds.push(JSON.parse(String(init.body)).id);
  await network;
  return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
    status: answer.status,
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;

// Nothing is shown as saved until the server has saved it.
answer = { status: 500, body: { error: "failed" } };
await assert.rejects(store.getState().addBooking("trip", payment));
assert.deepEqual(shown(), []);
answer = { status: 201, body: saved };
await store.getState().addBooking("trip", payment);
assert.deepEqual(shown(), ["saved Lunch confirmed"]);
// The repeat after a lost answer names the same payment, which is shown once.
await store.getState().addBooking("trip", payment);
assert.deepEqual(shown(), ["saved Lunch confirmed"]);
assert.deepEqual(sentIds, ["local", "local"]);

answer = { status: 403, body: { error: "forbidden" } };
await assert.rejects(store.getState().updateBooking("trip", "saved", { status: "cancelled" }));
await assert.rejects(store.getState().removeBooking("trip", "saved"));
assert.deepEqual(shown(), ["saved Lunch confirmed"]);
answer = { status: 200, body: { ...saved, status: "cancelled" } };
await store.getState().updateBooking("trip", "saved", { status: "cancelled" });
assert.deepEqual(shown(), ["saved Lunch cancelled"]);
answer = { status: 204 };
await store.getState().removeBooking("trip", "saved");
assert.deepEqual(shown(), []);

// Another visit shows what was saved before.
answer = { status: 200, body: { saved: [{ ...saved, category: "ticket" }], offers: [] } };
await store.getState().fetchBookings("trip");
assert.deepEqual(shown(), ["saved Lunch confirmed"]);
assert.equal(store.getState().trips[0]!.bookings[0]!.category, "other");
assert.equal(store.getState().trips[0]!.bookings[0]!.createdAt, payment.createdAt);

assert.deepEqual([...new Set(requests.filter((request) => request.includes(" /trips/")))], [
  "POST /trips/trip/bookings",
  "PATCH /trips/trip/bookings/saved",
  "DELETE /trips/trip/bookings/saved",
  "GET /trips/trip/bookings",
]);

// The first answer about the whole trip fills the budget page, but a slow one does not undo a limit saved meanwhile.
const cache = new QueryClient();
const shownLimit = () => cache.getQueryData<{ total_budget: number }>(tripQueryKeys.budget("trip"))?.total_budget;
answer = { status: 200, body: { budget: { total_budget: 3000 } } };
await prefetchTripWorkspaceSections(cache, "trip");
assert.equal(shownLimit(), 3000);
network = new Promise((resolve) => setTimeout(resolve, 50));
const slow = prefetchTripWorkspaceSections(cache, "trip");
await new Promise((resolve) => setTimeout(resolve, 20));
cache.setQueryData(tripQueryKeys.budget("trip"), { total_budget: 100 });
await slow;
assert.equal(shownLimit(), 100);
cache.clear();

// Excel files are in the language of the interface and hold the budget of the person who exports.
Object.assign(globalThis, { require: createRequire(new URL("../src/i18n/messages.ts", import.meta.url)) });
const { default: i18n, changeAppLanguage } = await import("../src/i18n/config");
const { exportActivitiesToExcel, exportRouteToExcel, exportTripRoutePlanToExcel } = await import("../src/lib/pdfExport");
let file: { name: string; blob: Blob };
globalThis.document = {
  createElement: () => ({ click() { file.name = this.download; }, download: "" }),
} as unknown as Document;
URL.createObjectURL = (blob) => {
  file = { name: "", blob: blob as Blob };
  return "blob:test";
};
async function sheets(): Promise<Record<string, unknown[][]>> {
  const workbook = new excelJs.Workbook();
  await workbook.xlsx.load(await file.blob.arrayBuffer());
  return Object.fromEntries(workbook.worksheets.map((sheet) => {
    const rows: unknown[][] = [];
    sheet.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
    return [sheet.name, rows];
  }));
}
const route = {
  destination: "Brest", description: "Two days", totalDuration: "2 days",
  points: [{ name: "Fortress", description: "Memorial", category: "culture", estimatedCost: 80 }],
  budget: { transport: 120, accommodation: 200, food: 50, activities: 80, total: 450 },
} as unknown as Parameters<typeof exportRouteToExcel>[0];
const plan = {
  tripName: "Brest",
  stops: [{ day: 1, time: "09:30", name: "Fortress", description: "Memorial" }],
  legs: [],
  budget: { currency: "BYN", total_spent: 51, categories: [{ id: "food", spent: 51 }, { id: "transport", spent: 0 }] },
};
for (const locale of ["en", "ru", "be", "zh"] as const) {
  await changeAppLanguage(locale);
  const text = (key: string) => i18n.t(key);
  await exportRouteToExcel(route);
  const [exported] = Object.values(await sheets());
  assert.deepEqual(exported!.slice(0, 4).map((row) => row[0]), [text("pdf.route"), text("pdf.description"), text("pdf.duration"), "Nr"]);
  assert.deepEqual(exported!.at(-1), [text("pdf.total"), "", "", "", 450]);
  assert.equal(file!.name, `Brest_${text("pdf.routeFilename")}.xlsx`);
  await exportActivitiesToExcel([{ name: "Fortress", category: "culture", price: 80 }], "");
  assert.deepEqual((await sheets())[text("pdf.activities")]![0], [text("pdf.trip"), text("pdf.activities")]);
  await exportTripRoutePlanToExcel(plan, locale);
  assert.deepEqual((await sheets())[text("pdf.budget")], [
    [text("pdf.category"), text("pdf.cost"), text("pdf.currency")],
    [text("tripWorkspace.budget.categories.food"), 51, "BYN"],
    [text("pdf.total"), 51, "BYN"],
  ]);
}
await changeAppLanguage("en");
await exportRouteToExcel(route);
assert.doesNotMatch(JSON.stringify(await sheets()), /[А-Яа-я]/);

console.log("trip budget: amounts, estimate currency, first load, saved payments and Excel files passed");
