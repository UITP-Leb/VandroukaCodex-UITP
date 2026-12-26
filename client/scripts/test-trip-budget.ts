/** Budget amounts, the currency of an estimate and payments that are kept on the server. */
import assert from "node:assert/strict";
import { createStore } from "zustand/vanilla";
import { tripEstimate } from "../src/hooks/useTripEstimateSummary";
import { createPlanSlice } from "../src/store/trips/planSlice";
import type { TripsState } from "../src/store/trips/state";
import type { Trip, TripBooking } from "../src/types/trip";
import { createEmptyBudget, formatBudgetAmount } from "../src/types/tripBudget";

// A negative amount keeps its sign in every currency.
assert.equal(formatBudgetAmount(200, "BYN", "en"), "200 BYN");
assert.equal(formatBudgetAmount(-200, "BYN", "en"), "-200 BYN");
assert.equal(formatBudgetAmount(-20.5, "USD", "en"), "-$20.50");
assert.equal(formatBudgetAmount(-20, "EUR", "en"), "-€20");
assert.equal(createEmptyBudget().currency, "BYN");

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
let answer: { status: number; body?: unknown } = { status: 500 };
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  requests.push(`${init?.method ?? "GET"} ${new URL(String(url), "http://localhost").pathname.replace(/^.*\/trips\//, "/trips/")}`);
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

console.log("trip budget: amounts, estimate currency and saved payments passed");
