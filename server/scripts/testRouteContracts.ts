/** Pure rules of a saved route and of trip dates. Needs no database. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { routeGraphIssues } from "../src/trips/routeGraphValidation.js";

// The mapper module opens a lazy pool, so it only needs an address. Nothing connects to it.
process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
const { tripCalendarDay } = await import("../src/trips/mapper.js");
const { buildEnhancedRoutePlanFromPlaces } = await import("../src/trips/routeEnhancements.js");
const { findStopSlot } = await import("../src/trips/routePlacement.js");
const { estimateLocalTransportBetweenCoordinates } = await import("../src/trips/transportEstimator.js");
const { tripDurationDays } = await import("../src/lib/tripTravelDates.js");

if (process.env.PRINT_CALENDAR_DAY) {
  process.stdout.write(tripCalendarDay(new Date(2026, 10, 6)) ?? "");
  process.exit(0);
}

const cases: Array<[string, unknown[], unknown[], number]> = [
  ["empty route", [], [], 0],
  ["single stop", [{ id: "a" }], [], 0],
  ["connected route", [{ id: "a" }, { id: "b" }], [{ fromStopId: "a", toStopId: "b" }], 0],
  ["snake case endpoints", [{ id: "a" }, { id: "b" }], [{ from_stop_id: "a", to_stop_id: "b" }], 0],
  ["implicit stop ids", [{}, {}], [{ fromStopId: "stop-0", toStopId: "stop-1" }], 0],
  ["unknown first stop", [{ id: "a" }], [{ fromStopId: "foreign-id", toStopId: "a" }], 1],
  ["unknown last stop", [{ id: "a" }], [{ fromStopId: "a", toStopId: "foreign-id" }], 1],
  ["both endpoints missing", [{ id: "a" }], [{}], 2],
  ["duplicate stop ids", [{ id: "a" }, { id: "a" }], [], 1],
  ["explicit id equal to an implicit one", [{ id: "stop-1" }, {}], [], 1],
  ["blank stop id", [{ id: "" }], [], 1],
];
for (const [name, stops, legs, expected] of cases) {
  const issues = routeGraphIssues({ stops, legs } as Parameters<typeof routeGraphIssues>[0]);
  assert.equal(issues.length, expected, name);
}

// A day that cannot hold all places keeps their order and gives every place its own time.
const crowded = ["zoo", "theatre", "museum", "garden", "square", "library", "bridge", "arch"];
for (const tripDays of [1, 2]) {
  const { stops } = buildEnhancedRoutePlanFromPlaces(
    crowded.map((id, index) => ({ id, name: id, description: "", lat: 53.9 + index * 0.004, lng: 27.55 })),
    { tripDays }
  );
  assert.deepEqual(stops.map((stop) => stop.id), crowded);
  const starts = stops.map((stop) => `${stop.day} ${stop.time}`);
  assert.deepEqual(starts, [...new Set(starts)].sort(), "starts grow from place to place");
  assert.equal(starts.at(-1), `${tripDays} 17:30`);
}
// Places that fit keep their usual times.
const calm = buildEnhancedRoutePlanFromPlaces(
  crowded.slice(0, 3).map((id, index) => ({ id, name: id, description: "", lat: 53.9 + index * 0.004, lng: 27.55 })),
  { tripDays: 1 }
);
assert.deepEqual(calm.stops.map((stop) => stop.time), ["09:30", "12:06", "14:42"]);

// A long trip is filled to its last day.
assert.equal(tripDurationDays("2027-06-01", "2027-06-21"), 21);
for (const [count, tripDays] of [[5, 21], [40, 20]] as const) {
  const { stops } = buildEnhancedRoutePlanFromPlaces(
    Array.from({ length: count }, (_, index) => ({ id: `p${index}`, name: `p${index}`, description: "", lat: 53.9 + index * 0.004, lng: 27.55 })),
    { tripDays }
  );
  assert.equal(stops[0]!.day, 1);
  assert.equal(stops.at(-1)!.day, tripDays);
}

// Neighbouring places between two stations are not linked through both of them.
const byTrain = (from: [number, number], to: [number, number]) =>
  estimateLocalTransportBetweenCoordinates({ lat: from[0], lon: from[1] }, { lat: to[0], lon: to[1] }, "train")!;
const neighbours = byTrain([54.2, 30.37], [54.25, 30.37]);
assert.ok(neighbours.distanceKm < 10 && neighbours.durationMinutes < 40, JSON.stringify(neighbours));
const minskBrest = byTrain([53.9006, 27.559], [52.0976, 23.7341]);
assert.ok(minskBrest.via.length > 0 && minskBrest.distanceKm > 300, JSON.stringify(minskBrest));

assert.equal(tripCalendarDay("2026-11-06"), "2026-11-06");
assert.equal(tripCalendarDay("2026-11-06T00:00:00.000Z"), "2026-11-06");
assert.equal(tripCalendarDay(null), null);
assert.equal(tripCalendarDay("invalid"), null);
// PostgreSQL DATE arrives as a local midnight: the day must not move in any server time zone.
for (const TZ of ["UTC", "Europe/Minsk", "America/Los_Angeles", "Pacific/Auckland"]) {
  const output = execFileSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], {
    encoding: "utf8",
    env: { ...process.env, TZ, PRINT_CALENDAR_DAY: "1" },
  });
  assert.equal(output, "2026-11-06", TZ);
}
// A new route uses the whole trip instead of filling its first days.
const minsk = { lat: 53.9006, lng: 27.559 };
const nearby = (index: number) => ({ id: `p${index}`, name: `p${index}`, description: "", lat: minsk.lat + index * 0.01, lng: minsk.lng });
for (const [places, tripDays, days] of [
  [1, 7, [1]],
  [2, 5, [1, 5]],
  [3, 7, [1, 4, 7]],
  [6, 3, [1, 1, 2, 2, 3, 3]],
] as const) {
  const plan = buildEnhancedRoutePlanFromPlaces(Array.from({ length: places }, (_, index) => nearby(index)), { tripDays });
  assert.deepEqual(plan.stops.map((stop) => stop.day), days, `${places} places in ${tripDays} days`);
}

// One more place finds room among the stops the travellers have arranged.
const stop = (day: number, time: string, type = "attraction") => ({ day, time, type, ...minsk, durationMinutes: 120 });
const slot = (stops: ReturnType<typeof stop>[], tripDays: number, position?: number) =>
  findStopSlot(stops, minsk, { tripDays, mode: "drive", position });
assert.deepEqual(slot([], 3), { index: 0, day: 1, time: "09:30" });
assert.deepEqual(slot([stop(1, "10:00")], 3), { index: 1, day: 2, time: "09:45" }, "the next free day");
assert.deepEqual(slot([stop(1, "10:00"), stop(2, "10:00")], 2), { index: 2, day: 2, time: "12:45" }, "after the last stop");
assert.deepEqual(
  slot([stop(1, "10:00"), stop(2, "09:30"), stop(2, "12:30")], 2),
  { index: 1, day: 1, time: "12:45" },
  "the day with fewer stops"
);
assert.deepEqual(slot([stop(2, "10:00")], 2), { index: 1, day: 2, time: "12:45" });
assert.deepEqual(slot([stop(3, "10:00")], 2), { index: 0, day: 1, time: "09:30" }, "a stop outside the dates is not a guide");
assert.deepEqual(slot([stop(1, "09:30"), stop(1, "15:30")], 1, 1), { index: 1, day: 1, time: "12:15" }, "a gap between stops");
assert.deepEqual(slot([stop(1, "09:30"), stop(1, "11:30")], 1, 1), { index: 1, day: 1, time: "10:30" }, "order without a gap");
assert.deepEqual(slot([stop(1, "09:30"), stop(3, "09:30")], 3, 0), { index: 0, day: 1, time: "07:00" }, "before the first stop");
assert.deepEqual(
  slot([stop(1, "09:30"), stop(1, "21:00", "accommodation"), stop(2, "14:00")], 2, 1).index,
  2,
  "hotels and meals are not counted"
);
for (const count of [4, 12, 30]) {
  const stops: ReturnType<typeof stop>[] = [];
  for (let index = 0; index < count; index += 1) {
    const { index: at, day, time } = slot(stops, 3);
    stops.splice(at, 0, stop(day, time));
  }
  const order = stops.map((item) => `${item.day} ${item.time}`);
  assert.deepEqual(order, [...new Set(order)].sort(), `${count} places in a row keep the time order and have times of their own`);
  assert.ok(stops.every((item) => item.day >= 1 && item.day <= 3));
}

console.log(`Route contracts passed: ${cases.length} route graphs, trip dates in 4 time zones.`);
