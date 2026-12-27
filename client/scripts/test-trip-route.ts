/** Rules of the route page: transport of legs, long trips, trip dates, suggestions and road geometry. */
import assert from "node:assert/strict";
import { getLegModeOptions, type RouteLeg, type RouteStop } from "../src/types/tripRoute";
import type { AppEvent } from "../src/landing/data/eventsData";
import type { Trip } from "../src/types/trip";

// Belarus is east of Greenwich: a local midnight is still the day before there.
process.env.TZ = "Europe/Minsk";

let passed = 0;
async function test(name: string, run: () => void | Promise<void>) {
  await run();
  passed += 1;
  console.log(`PASS ${name}`);
}

type Point = [number, number];
const MINSK: Point = [53.9, 27.56];
const NEAR_MINSK: Point = [53.905, 27.57];
const BREST: Point = [52.1, 23.7];
const stop = (id: string, coordinates: Point, extra: Partial<RouteStop> = {}): RouteStop => ({
  id, type: "attraction", day: 1, time: "10:00", name: id, description: "", coordinates, tags: [], ...extra,
});
const leg = (from: string, to: string, extra: Partial<RouteLeg> = {}): RouteLeg => ({
  id: `${from}-${to}`, fromStopId: from, toStopId: to, mode: "drive", duration: "1 ч", distance: "10 км", ...extra,
});

let answer: (path: string) => unknown = () => ({});
const requests: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  requests.push(String(input));
  return Response.json(answer(String(input)));
}) as typeof fetch;

async function main() {
  const { enrichRouteLegsWithRouting, formatRouteDistance, formatRouteDuration, routeStopNumbers, ORIGIN_STOP_ID } = await import("../src/lib/routeLegRouting");
  const { rebuildLegsForStops } = await import("../src/components/trip-workspace/route/routeEditing");
  const { estimateTransportMetrics } = await import("../src/lib/transportEstimator");
  const { buildRoutePlanFromPlaces } = await import("../src/lib/tripLocationRouteSync");
  const dates = await import("../src/lib/tripTravelDates");
  const { calculateLegSegmentRoute, calculateRouteAlternatives, getCachedDrivingRoute } = await import("../src/lib/mapApi");
  const { buildRouteEventSuggestions, buildRouteNearbySuggestions } = await import("../src/lib/routeNearbySuggestions");

  await test("the chosen transport of a short way is shown and saved as it is", async () => {
    const stops = [stop("a", MINSK), stop("b", NEAR_MINSK)];
    const [shown] = await enrichRouteLegsWithRouting(stops, [leg("a", "b", { mode: "bus" })], "en");
    assert.equal(shown!.mode, "bus");
    assert.match(shown!.duration, /min$/);
    assert.match(shown!.distance, /(?:km| m)$/);
  });

  await test("a new pair of stops gets a short walk or the transport of the trip, an old pair keeps its leg", () => {
    const train = leg("b", "c", { mode: "train", bookedBookingId: "ticket", segments: [{ mode: "train" }] as unknown as RouteLeg["segments"] });
    const stops = [stop("a", MINSK), stop("new", NEAR_MINSK), stop("b", BREST), stop("c", MINSK)];
    const legs = rebuildLegsForStops(stops, [leg("a", "b", { mode: "walk" }), train], "bus");
    assert.deepEqual(legs.map((item) => item.mode), ["walk", "bus", "train"]);
    assert.deepEqual(legs[2], train);
    assert.deepEqual(rebuildLegsForStops([stops[0]!, stops[2]!], [], null).map((item) => item.mode), ["drive"]);
  });

  await test("walking is offered for a way of up to two kilometres", () => {
    const modes = (item: RouteLeg, km: number) => getLegModeOptions(item, km).map((option) => option.mode);
    assert.deepEqual(modes(leg("a", "b", { distance: "≈2.6 км" }), 1.9), ["drive", "bus", "train", "walk"]);
    assert.deepEqual(modes(leg("a", "b"), 2.1), ["drive", "bus", "train"]);
    assert.ok(modes(leg("a", "b", { mode: "walk" }), 40).includes("walk"));
  });

  await test("a distance below ten kilometres keeps its decimal", () => {
    assert.equal(formatRouteDistance(850, "ru"), "850 м");
    assert.equal(formatRouteDistance(2560, "ru"), "2.6 км");
    assert.equal(formatRouteDistance(12_600, "en"), "13 km");
  });

  await test("distances and times have the units of the page language", () => {
    const shown = (locale: string) => [
      formatRouteDistance(850, locale), formatRouteDistance(55_000, locale),
      formatRouteDuration(8100, locale), formatRouteDuration(7200, locale), formatRouteDuration(1500, locale),
    ];
    assert.deepEqual(shown("ru"), ["850 м", "55 км", "2 ч 15 мин", "2 ч", "25 мин"]);
    assert.deepEqual(shown("be"), ["850 м", "55 км", "2 г 15 хв", "2 г", "25 хв"]);
    assert.deepEqual(shown("en"), ["850 m", "55 km", "2 h 15 min", "2 h", "25 min"]);
    assert.deepEqual(shown("zh"), ["850 米", "55 公里", "2 小时 15 分钟", "2 小时", "25 分钟"]);
  });

  await test("a train between neighbouring places does not go around through two stations", () => {
    const train = (from: Point, to: Point) =>
      estimateTransportMetrics({ lat: from[0], lon: from[1] }, { lat: to[0], lon: to[1] }, "train")!;
    const neighbours = train([54.2, 30.37], [54.25, 30.37]);
    assert.ok(neighbours.distanceKm < 10 && neighbours.durationMinutes < 40, JSON.stringify(neighbours));
    assert.equal(train(MINSK, BREST).source, "local-rail-graph");
  });

  await test("a stop has one number in the list and on the map", () => {
    const listed = [stop("a", MINSK), stop("lunch", MINSK, { type: "restaurant" }), stop("b", BREST)];
    const inList = routeStopNumbers(listed);
    const onMap = routeStopNumbers([stop(ORIGIN_STOP_ID, MINSK, { type: "start" }), ...listed]);
    assert.deepEqual([...inList], [["a", 1], ["lunch", 2], ["b", 3]]);
    assert.deepEqual([...onMap], [...inList]);
  });

  await test("a long trip is filled to its last day", () => {
    assert.equal(dates.tripDurationDays("2027-06-01", "2027-06-21"), 21);
    const places = Array.from({ length: 40 }, (_, index) => ({
      id: `p${index}`, name: `p${index}`, description: "", coordinates: [53.9 + index * 0.004, 27.56] as Point,
    }));
    const lastDay = (count: number, startDate: string, endDate: string) =>
      buildRoutePlanFromPlaces(places.slice(0, count), dates.tripDurationDays(startDate, endDate), { startDate, endDate }).stops.at(-1)!.day;
    assert.equal(lastDay(5, "2027-06-01", "2027-06-21"), 21);
    assert.equal(lastDay(40, "2027-06-01", "2027-06-20"), 20);
  });

  await test("a date in a week is counted from the day of the traveller", () => {
    const expected = new Date();
    expected.setDate(expected.getDate() + 7);
    const day = [expected.getFullYear(), expected.getMonth() + 1, expected.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
    assert.equal(dates.resolveTravelDateString("auto +7 days"), day);
    const trip = (startDate: string | undefined, departureDate: string, onboardingCompleted = false) =>
      ({ startDate, creationState: { onboardingCompleted, travelDates: { departureDate } } }) as unknown as Trip;
    assert.equal(dates.resolveTripStartDate(trip(undefined, "auto +7 days")), day);
    assert.equal(dates.resolveTripStartDate(trip("2027-06-01", "auto +7 days", true)), "2027-06-01");
    assert.equal(dates.resolveTripStartDate(trip("2027-06-01", "2027-07-01", true)), "2027-06-01");
  });

  await test("the best road stays the first one after it was drawn on the map", async () => {
    const road = (km: number) => ({
      distance: km * 1000, duration: km * 60, geometry: { coordinates: [[27.56, 53.9], [27.6, 53.95], [27.7, 54]] },
    });
    answer = () => ({ routes: [road(100), road(130), road(190)] });
    const [from, to] = [{ lat: 53.9, lon: 27.56 }, { lat: 54, lon: 27.7 }];
    assert.equal((await calculateLegSegmentRoute(from, to, "transit"))!.distance, 100_000);
    assert.equal(getCachedDrivingRoute(from, to)!.distance, 100_000);
    assert.equal((await calculateLegSegmentRoute(from, to, "drive"))!.distance, 100_000);
    const again = await calculateRouteAlternatives(from, to);
    assert.deepEqual(again.map((route) => route.distance), [100_000, 130_000, 190_000]);
    assert.equal(requests.filter((url) => url.includes("/route/v1/")).length, 1);
  });

  const corridor = [{ legId: "leg", fromStopId: "a", toStopId: "b", points: [[53.9, 27.5], [53.9, 27.7]] as Point[] }];

  await test("a place is suggested for what it is, not for letters inside its words", async () => {
    const place = (id: string, category: string, name: string, description: string, lng: number) => ({
      id, category, name, description, coordinates: [53.9, lng], rating: null, price: null, duration: null, image: "",
    });
    const catalog = [
      { ...place("cathedral", "culture", "Кафедральный собор", "Концерт фортепиано, рядом парковка и лестница", 27.52), nameZh: "明斯克主教座堂" },
      place("cafe", "culture", "Кафе у ратуши", "Домашняя еда", 27.56),
      place("fort", "culture", "Пятый форт", "Фортификация", 27.6),
      place("cycling", "culture", "Августовский канал", "Велосипедный маршрут", 27.64),
    ];
    answer = () => ({ items: catalog });
    const suggested = async (goal: "gastro" | "castles" | "nature" | "active", customWish = "") =>
      (await buildRouteNearbySuggestions({ routeSegments: corridor, goals: customWish ? [] : [goal], customWish, locale: "ru" })).map((item) => item.id);
    assert.deepEqual(await suggested("gastro"), ["cafe"]);
    assert.deepEqual(await suggested("nature"), []);
    assert.deepEqual(await suggested("active"), ["cycling"]);
    assert.deepEqual(await suggested("gastro", "хочу кафе"), ["cafe"]);
    assert.deepEqual(await suggested("gastro", "кафедральный"), ["cathedral"]);
    assert.deepEqual(await suggested("gastro", "主教座堂"), ["cathedral"]);
  });

  await test("an event is saved with its own text only", () => {
    const event = {
      id: "fest", title: "Фестиваль", description: "Музыка у замка", image: "", dateLabel: "12 июня",
      eventDate: "2027-06-12", eventTime: "18:00", latitude: 53.9, longitude: 27.6,
    } as unknown as AppEvent;
    const [suggestion] = buildRouteEventSuggestions({
      routeSegments: corridor, events: [event], tripStartDate: "2027-06-10", tripEndDate: "2027-06-14",
    });
    assert.equal(suggestion!.description, "Музыка у замка");
    assert.equal(suggestion!.eventStartDate, "2027-06-12");
  });

  await test("a refusal by the plan is named wherever a place is added, other failures keep their own text", async () => {
    const { ApiError } = await import("../src/lib/apiClient");
    const { routeSaveErrorText } = await import("../src/lib/routePointLimit");
    const t = (key: string, options?: Record<string, unknown>) => (options ? `${key} ${options.max}` : key);
    const refusal = new ApiError(402, "", { code: "ROUTE_POINT_LIMIT", maxRoutePoints: 5 });
    for (const action of ["tripWorkspace.calendar.createEventError", "tripWorkspace.route.nearbySuggestion.addError"]) {
      assert.equal(routeSaveErrorText(refusal, t, action), "tripWorkspace.locations.freeRoutePointLimit 5");
      assert.equal(routeSaveErrorText(new ApiError(500, "", {}), t, action), action);
    }
  });

  console.log(`Trip route: ${passed} checks passed`);
}

void main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
