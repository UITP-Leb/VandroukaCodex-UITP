/**
 * Finds a slot for one new stop in a route the travellers have already arranged.
 * Every other stop keeps its day and time, so the new one goes where there is room.
 */
import {
  formatTime,
  timeMinutes,
  travelMinutes,
  type PlannedRouteLegMode,
  type RoutePlaceInput,
} from "./routeEnhancements.js";

const DAY_START = 9 * 60 + 30;
const DAY_END = 19 * 60;
const EARLIEST_START = 7 * 60;
const LATEST_START = 21 * 60;
const VISIT_MINUTES = 120;
const PAUSE_MINUTES = 30;
const STOPS_PER_DAY = 2;

export type ScheduledStop = {
  day: number;
  time: string;
  type: string;
  lat: number;
  lng: number;
  durationMinutes: number | null;
};

export type StopSlot = {
  /** The new stop goes before the stop with this index; the length of the list means the end. */
  index: number;
  day: number;
  time: string;
};

type PlacementOptions = {
  tripDays: number;
  mode: PlannedRouteLegMode;
  /** Wanted place among the points of interest; hotels and meals are not counted. */
  position?: number;
  /** Or the index of the stop it has to precede. */
  before?: number;
};

function asPlace(point: { lat: number; lng: number }): RoutePlaceInput {
  return { id: "", name: "", description: "", lat: point.lat, lng: point.lng };
}

function roundUp(minutes: number): number {
  return Math.ceil(minutes / 5) * 5;
}

function isPrimary(stop: ScheduledStop): boolean {
  return stop.type !== "accommodation" && stop.type !== "restaurant" && stop.type !== "free-day";
}

export function findStopSlot(
  stops: ScheduledStop[],
  place: { lat: number; lng: number },
  options: PlacementOptions
): StopSlot {
  const travel = (from: { lat: number; lng: number } | undefined, to: { lat: number; lng: number }) =>
    travelMinutes(from && asPlace(from), asPlace(to), options.mode);
  const startOf = (stop: ScheduledStop) => timeMinutes(stop.time);
  const earliestAfter = (stop: ScheduledStop) =>
    roundUp(startOf(stop) + (stop.durationMinutes ?? VISIT_MINUTES) + PAUSE_MINUTES + travel(stop, place));
  const latestBefore = (stop: ScheduledStop) =>
    startOf(stop) - travel(place, stop) - PAUSE_MINUTES - VISIT_MINUTES;
  const morning = (previous: ScheduledStop | undefined) =>
    Math.min(roundUp(DAY_START + travel(previous, place)), DAY_END - VISIT_MINUTES);
  const slot = (index: number, day: number, minutes: number): StopSlot => ({ index, day, time: formatTime(minutes) });
  /** A place that no longer fits into the day still gets a time of its own: with equal times neither can be edited. */
  const eveningAfter = (previous: ScheduledStop) => {
    const start = startOf(previous);
    const evening = Math.min(earliestAfter(previous), LATEST_START);
    return evening > start ? evening : Math.min(start + PAUSE_MINUTES, Math.floor((start + 24 * 60) / 2));
  };

  /** Between two neighbours of the route: their order matters more than a free gap. */
  const between = (index: number): StopSlot => {
    const previous = stops[index - 1];
    const next = stops[index];
    if (!previous && !next) return slot(0, 1, DAY_START);
    if (!previous) {
      const latest = latestBefore(next!);
      if (latest >= DAY_START) return slot(index, next!.day, DAY_START);
      if (next!.day > 1) return slot(index, next!.day - 1, DAY_START);
      return slot(index, next!.day, Math.min(startOf(next!), Math.max(EARLIEST_START, latest)));
    }
    const earliest = earliestAfter(previous);
    if (!next) {
      if (earliest + VISIT_MINUTES <= DAY_END || previous.day >= options.tripDays) {
        return slot(index, previous.day, eveningAfter(previous));
      }
      return slot(index, previous.day + 1, morning(previous));
    }
    if (next.day === previous.day) {
      if (earliest <= latestBefore(next)) return slot(index, previous.day, earliest);
      return slot(index, previous.day, Math.floor((startOf(previous) + startOf(next)) / 2));
    }
    if (earliest + VISIT_MINUTES <= DAY_END) return slot(index, previous.day, earliest);
    if (next.day - previous.day > 1) return slot(index, previous.day + 1, morning(previous));
    const start = morning(previous);
    if (start <= latestBefore(next)) return slot(index, next.day, start);
    return slot(index, previous.day, eveningAfter(previous));
  };

  if (options.before !== undefined) return between(options.before);
  if (options.position !== undefined) {
    const primary = stops.flatMap((stop, index) => (isPrimary(stop) ? [index] : []));
    return between(primary[Math.max(0, options.position)] ?? stops.length);
  }

  const last = stops[stops.length - 1];
  if (!last) return slot(0, 1, DAY_START);
  const lastDay = Math.max(...stops.map((stop) => stop.day));
  if (lastDay < options.tripDays) return slot(stops.length, lastDay + 1, morning(last));

  const indexesOn = (day: number) => stops.flatMap((stop, index) => (stop.day === day ? [index] : []));
  const endOf = (day: number) => {
    const before = stops.flatMap((stop, index) => (stop.day <= day ? [index] : []));
    return (before[before.length - 1] ?? -1) + 1;
  };
  const tryDay = (day: number): StopSlot | null => {
    const indexes = indexesOn(day);
    const end = endOf(day);
    if (indexes.length === 0) return slot(end, day, morning(stops[end - 1]));
    const lastOfDay = stops[indexes[indexes.length - 1]!]!;
    const afterLast = Math.max(DAY_START, earliestAfter(lastOfDay));
    if (afterLast + VISIT_MINUTES <= DAY_END) return slot(end, day, afterLast);
    for (const [order, index] of indexes.entries()) {
      const next = stops[index]!;
      const previous = order === 0 ? undefined : stops[indexes[order - 1]!]!;
      const start = previous ? earliestAfter(previous) : DAY_START;
      if (start <= latestBefore(next)) return slot(index, day, start);
    }
    return null;
  };

  // The end of the route is where people look for a place they have just added.
  if (lastDay === options.tripDays && indexesOn(lastDay).length < STOPS_PER_DAY) {
    const atEnd = tryDay(lastDay);
    if (atEnd) return atEnd;
  }
  const days = Array.from({ length: options.tripDays }, (_, index) => index + 1)
    .sort((a, b) => indexesOn(a).length - indexesOn(b).length || a - b);
  for (const day of days) {
    const found = tryDay(day);
    if (found) return found;
  }
  // Every day is full: the calmest one gets the place in the evening.
  const day = days[0] ?? 1;
  const end = endOf(day);
  const previous = stops[end - 1];
  return slot(end, day, previous?.day === day ? eveningAfter(previous) : DAY_START);
}
