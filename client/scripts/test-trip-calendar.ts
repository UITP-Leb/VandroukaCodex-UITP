/** Behaviour of the trip calendar: moving and saving cards, and adding events and places to the route. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  applyDragEnd,
  buildManualEvent,
  calendarChanges,
  calendarSaveErrorKey,
  moveEventBetweenDays,
  rebuildRouteLegs,
  routeStopFromManualEvent,
  sortEventsChronologically,
  tripWeekOffset,
} from "../src/components/trip-workspace/calendar/calendarModel";
import { ownChoiceRemoval } from "../src/components/trip-workspace/route/routeEditing";
import type { AppEvent } from "../src/landing/data/eventsData";
import { ApiError, setAccessToken } from "../src/lib/apiClient";
import { addCalendarEventToTrip, eventRouteSlot } from "../src/lib/calendarEventRoute";
import { matchCatalogLocationId } from "../src/lib/tripItineraryEvents";
import { resolveTripEndDate, resolveTripStartDate, scheduleRouteSlots } from "../src/lib/tripTravelDates";
import { useTripsStore } from "../src/store/tripsStore";
import type { Trip } from "../src/types/trip";
import type { CalendarDay, CalendarEvent } from "../src/types/tripCalendar";
import type { RouteLeg, RouteStop } from "../src/types/tripRoute";

let passed = 0;
async function test(name: string, run: () => void | Promise<void>) {
  await run();
  passed += 1;
  console.log(`PASS ${name}`);
}

const DAY1 = "2027-06-10";
const DAY2 = "2027-06-11";
const card = (id: string, time: string | null, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  type: "activity",
  date: DAY1,
  ...(time ? { time } : {}),
  tagKey: "",
  tagFallback: "",
  titleKey: "",
  titleFallback: id,
  lines: [{ key: "", fallback: time ?? "" }],
  ...extra,
});
const day = (date: string, events: CalendarEvent[]): CalendarDay => ({ date, events });
const plan = (days: CalendarDay[], date = DAY1) =>
  days.find((item) => item.date === date)!.events.map((event) => `${event.id} ${event.time ?? "-"}`);
const stop = (id: string, dayNumber: number, time: string, coordinates: [number, number] = [53.9, 27.56]): RouteStop => ({
  id, type: "attraction", day: dayNumber, time, name: id, description: "", coordinates, tags: [],
});
const leg = (from: string, to: string, extra: Partial<RouteLeg> = {}): RouteLeg => ({
  id: `${from}-${to}`, fromStopId: from, toStopId: to, mode: "drive", duration: "1 ч", distance: "60 км", ...extra,
});

async function main() {
  await test("a card moved inside its day takes the time of the new place", () => {
    const days = [day(DAY1, [card("a", "09:30"), card("b", "12:00"), card("c", "15:00")])];
    const up = applyDragEnd(days, "c", "a", DAY1);
    assert.equal(up.changed, true);
    assert.deepEqual(plan(up.next), ["c 09:30", "a 12:00", "b 15:00"]);
    assert.deepEqual(plan(applyDragEnd(days, "a", "b", DAY1).next), ["b 09:30", "a 12:00", "c 15:00"]);
  });

  await test("a booking keeps its own time when cards around it change places", () => {
    const booking = card("booking", "12:00", { type: "hotel", bookingId: "b1" });
    const days = [day(DAY1, [card("a", "09:30"), booking, card("c", "15:00")])];
    assert.deepEqual(plan(applyDragEnd(days, "c", "a", DAY1).next), ["c 09:30", "booking 12:00", "a 15:00"]);
  });

  await test("cards without a time get one in the order they were put in", () => {
    const days = [day(DAY1, [card("a", null), card("b", null)])];
    assert.deepEqual(plan(applyDragEnd(days, "b", "a", DAY1).next), ["b 10:00", "a 11:00"]);
  });

  await test("a card moved to another day keeps its time and stands by the clock", () => {
    const days = [day(DAY1, [card("a", "14:00")]), day(DAY2, [card("x", "10:00"), card("y", "16:00")])];
    const over = moveEventBetweenDays(days, "a", DAY1, DAY2);
    const { next } = applyDragEnd(over, "a", "x", DAY1);
    assert.deepEqual(plan(next, DAY2), ["x 10:00", "a 14:00", "y 16:00"]);
  });

  await test("cards of the same time keep the order they came in", () => {
    const events = [card("z", "10:00"), card("a", "10:00"), card("m", "09:00")];
    assert.deepEqual(sortEventsChronologically(events).map((event) => event.id), ["m", "z", "a"]);
  });

  await test("only the changed cards are saved, with the place this page saw them in", () => {
    const before = [day(DAY1, [card("a", "09:30"), card("b", "12:00"), card("c", "15:00")]), day(DAY2, [card("x", "10:00")])];
    const { next } = applyDragEnd(before, "b", "a", DAY1);
    const { events, order } = calendarChanges(before, next, "b");
    assert.deepEqual(
      events.map((event) => [event.id, event.date, event.time, event.previous_date, event.previous_time]),
      [["b", DAY1, "09:30", DAY1, "12:00"], ["a", DAY1, "12:00", DAY1, "09:30"]],
    );
    assert.deepEqual(order, ["b", "a", "c"]);
    assert.deepEqual(calendarChanges(before, before, "nothing").events, []);
  });

  await test("a calendar changed by somebody else is reported in its own words", () => {
    assert.equal(calendarSaveErrorKey(new ApiError(409, "", { code: "CALENDAR_STALE" })), "tripWorkspace.calendar.staleError");
    assert.equal(calendarSaveErrorKey(new Error("offline")), "tripWorkspace.calendar.saveError");
  });

  await test("a leg with its booking and segments stays with its own pair of stops", () => {
    const minsk: [number, number] = [53.9, 27.56];
    const brest: [number, number] = [52.1, 23.7];
    const train = leg("b", "c", { mode: "train", bookedBookingId: "ticket", segments: [{ mode: "train" }] as unknown as RouteLeg["segments"] });
    const stops = [stop("a", 1, "10:00", minsk), stop("new", 1, "11:00", brest), stop("b", 1, "12:00", minsk), stop("c", 2, "10:00", brest)];
    const legs = rebuildRouteLegs(stops, [leg("a", "b"), train], "bus");
    assert.deepEqual(legs.map((item) => `${item.fromStopId}>${item.toStopId} ${item.mode}`), ["a>new bus", "new>b bus", "b>c train"]);
    assert.deepEqual(legs[2], train);
    assert.ok(legs.slice(0, 2).every((item) => !item.bookedBookingId));
  });

  await test("the text of a new event does not repeat its time", () => {
    const t = ((key: string) => key) as never;
    const make = (notes: string) =>
      routeStopFromManualEvent(buildManualEvent("activity", DAY1, "Прогулка", "10:30", notes), "activity", DAY1, [], [53.9, 27.56], t)!;
    assert.equal(make("").description, "");
    assert.equal(make("Встреча у входа").description, "Встреча у входа");
    assert.equal(make("").time, "10:30");
  });

  await test("a member gives up only their own choice of a shared place", () => {
    const members = [{ id: "u1", membershipId: "m1" }, { id: "u2", membershipId: "m2" }];
    const trip = (role: string) => ({ members, permissions: { role } }) as unknown as Trip;
    const choice = (assignedMembershipIds: string[], addedBy: string | null = null) => ({ addedBy, assignedMembershipIds }) as never;
    assert.deepEqual(ownChoiceRemoval(choice(["m1", "m2"]), trip("organizer"), "m1"), { remaining: ["m2"] });
    assert.deepEqual(ownChoiceRemoval(choice(["m1"]), trip("editor"), "m1"), { remaining: [] });
    assert.equal(ownChoiceRemoval(choice(["m2"]), trip("organizer"), "m1"), null);
    assert.deepEqual(ownChoiceRemoval(choice([]), trip("organizer"), "m1"), { remaining: [] });
    assert.equal(ownChoiceRemoval(choice([]), trip("editor"), "m1"), null);
  });

  await test("\"Today\" opens the week of today, or the nearest week of the trip", () => {
    assert.equal(tripWeekOffset(DAY1, "2027-06-23", "2027-06-19"), 1);
    assert.equal(tripWeekOffset(DAY1, "2027-06-23", "2027-06-12"), 0);
    assert.equal(tripWeekOffset(DAY1, "2027-06-23", "2027-01-01"), 0);
    assert.equal(tripWeekOffset(DAY1, "2027-06-23", "2028-01-01"), 1);
  });

  await test("ten places of one day keep their order and get different times", () => {
    const slots = scheduleRouteSlots(
      Array.from({ length: 10 }, () => ({ coordinates: [53.9, 27.56] as [number, number], durationMinutes: 120 })),
      1,
    );
    const starts = slots.map((slot) => slot.time);
    assert.equal(new Set(starts).size, 10);
    assert.deepEqual([...starts].sort(), starts);
    assert.ok(starts.at(-1)! <= "17:30");
  });

  await test("an event stands among the stops of its own day", () => {
    const stops = [stop("a", 1, "10:00"), stop("b", 1, "15:00"), stop("c", 2, "10:00"), stop("d", 3, "10:00")];
    // By its time.
    assert.deepEqual(eventRouteSlot(stops, 1, "12:30"), { index: 1, time: "12:30" });
    assert.deepEqual(eventRouteSlot(stops, 1, undefined), { index: 1, time: "12:00" });
    assert.deepEqual(eventRouteSlot(stops, 2, "09:00", 0), { index: 2, time: "09:00" });
    // The nearest point of the map belongs to the first day, the event to the third.
    assert.deepEqual(eventRouteSlot(stops, 3, undefined, 1), { index: 3, time: "10:00" });
    assert.deepEqual(eventRouteSlot(stops, 1, undefined, 2), { index: 2, time: "15:00" });
    // A day without stops.
    assert.deepEqual(eventRouteSlot([stops[0]!, stops[3]!], 2, undefined, 0), { index: 1, time: "12:00" });
    assert.deepEqual(eventRouteSlot([], 1, undefined, 0), { index: 0, time: "12:00" });
  });

  await test("a place is recognised by its name first and by the nearest point after that", () => {
    const places = [
      { id: "far", name: "Музей", coordinates: [53.915, 27.575] as [number, number] },
      { id: "near", name: "Парк", coordinates: [53.901, 27.561] as [number, number] },
      { id: "named", name: "Ратуша", coordinates: [53.903, 27.556] as [number, number] },
    ];
    assert.equal(matchCatalogLocationId({ name: " ратуша", coordinates: [53.9, 27.56] }, places), "named");
    assert.equal(matchCatalogLocationId({ name: "Сквер", coordinates: [53.9, 27.56] }, places), "near");
    assert.equal(matchCatalogLocationId({ name: "Сквер", coordinates: [52.1, 23.7] }, places), null);
  });

  // The two actions below talk to the server: its answers are given here.
  const requests: Array<{ method: string; path: string; body: unknown }> = [];
  let answer: (path: string) => unknown = () => ({});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://trip.test");
    const path = decodeURIComponent(url.pathname + url.search);
    requests.push({ method: init?.method ?? "GET", path, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(answer(path)), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  setAccessToken("test");
  const written = () => requests.filter((request) => request.method !== "GET");

  await test("adding a published event keeps the day in order and the other legs whole", async () => {
    const stops = [stop("a", 1, "10:00"), stop("b", 1, "15:00"), stop("c", 2, "10:00", [52.1, 23.7]), stop("d", 3, "10:00")];
    const train = leg("c", "d", { mode: "train", bookedBookingId: "ticket", segments: [{ mode: "train" }] as unknown as RouteLeg["segments"] });
    useTripsStore.setState({ trips: [{ id: "trip", name: "", ownerId: "u1", startDate: DAY1, endDate: "2027-06-12" } as unknown as Trip] });
    answer = (path) => (path.endsWith("/route") ? { stops, legs: [leg("a", "b"), leg("b", "c"), train] } : {});
    await addCalendarEventToTrip(
      { id: "fest", title: "Фестиваль", description: "", image: "", eventDate: DAY1, latitude: 52.1, longitude: 23.7 } as unknown as AppEvent,
      "trip",
    );
    const saved = requests.find((request) => request.method === "PUT")!.body as { stops: RouteStop[]; legs: RouteLeg[] };
    assert.deepEqual(saved.stops.map((item) => `${item.day} ${item.time} ${item.id}`), [
      "1 10:00 a", "1 12:00 route-event-fest", "1 15:00 b", "2 10:00 c", "3 10:00 d",
    ]);
    assert.deepEqual(saved.legs.at(-1), train);
    assert.equal(saved.legs[0]!.toStopId, "route-event-fest");
  });

  await test("a chat card adds the place it names, or nothing", async () => {
    // The interface texts behind this module are loaded with require(), as the bundler does.
    Object.assign(globalThis, { require: createRequire(new URL("../src/i18n/messages.ts", import.meta.url)) });
    const { handleTripChatCardAction } = await import("../src/lib/tripChatCardActions");
    const t = ((key: string) => key) as never;
    const press = (label: string) => handleTripChatCardAction("trip", null, label, t);
    const castle = { id: "mir", name: "Мирский замок", names: { en: "Mir Castle" }, coordinates: [53.45, 26.47] };
    const restaurant = { id: "cafe", name: "Ресторан «Беловежская пуща»", coordinates: [52.6, 23.8] };
    const add = "tripWorkspace.cards.addToRoute";
    answer = (path) => (path.includes("/locations/catalog") ? { items: [restaurant, castle] } : { selected: [] });

    requests.length = 0;
    assert.deepEqual(await press(add), { ok: false });
    assert.deepEqual(requests, []);
    const logError = console.error;
    console.error = () => undefined; // the refusal below is expected
    assert.equal((await press(`${add}: Беловежская пуща`)).ok, false);
    console.error = logError;
    assert.deepEqual(written(), []);

    for (const name of ["Мирский замок", "Mir Castle"]) {
      requests.length = 0;
      // No text comes back: a pressed button is not a question to the assistant.
      assert.deepEqual(await press(`${add}: ${name}`), { ok: true });
      assert.deepEqual(written().map((request) => (request.body as { catalog_location_id?: string }).catalog_location_id), ["mir"]);
    }
  });

  await test("the calendar opens on the dates of the trip, not on those of the wizard", () => {
    const wizard = { onboardingCompleted: true, travelDates: { departureDate: "2027-05-10", returnDate: "2027-05-12" } };
    const trip = { startDate: "2027-06-14", endDate: "2027-06-16", creationState: wizard } as unknown as Trip;
    assert.deepEqual([resolveTripStartDate(trip), resolveTripEndDate(trip)], ["2027-06-14", "2027-06-16"]);
    const undated = { creationState: wizard } as unknown as Trip;
    assert.deepEqual([resolveTripStartDate(undated), resolveTripEndDate(undated)], ["2027-05-10", "2027-05-12"]);
  });

  console.log(`Trip calendar: ${passed} checks passed`);
}

void main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
