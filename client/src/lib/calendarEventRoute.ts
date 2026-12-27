import type { AppEvent } from "@/landing/data/eventsData";
import { ensureTripOnServer } from "@/lib/ensureTripWorkspaceTrip";
import { defaultLegMode } from "@/lib/routeLegRouting";
import { saveRouteEdit } from "@/lib/routeEdits";
import { toDateInputValue } from "@/lib/dateUtils";
import { dispatchItineraryUpdated } from "@/lib/tripItineraryEvents";
import { resolveTripEndDate, resolveTripStartDate } from "@/lib/tripTravelDates";
import { useTripsStore, type Trip } from "@/store/tripsStore";
import type { RouteLeg, RouteStop } from "@/types/tripRoute";

export function eventHasRouteCoordinates(event: AppEvent | null | undefined): event is AppEvent {
  if (!event || event.latitude == null || event.longitude == null) return false;
  const lat = Number(event.latitude);
  const lng = Number(event.longitude);
  // Calendar events are Belarus tourism POIs, not arbitrary world coordinates.
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= 51 && lat <= 57 && lng >= 22 && lng <= 34;
}

/** Only an edition with a confirmed date that is not over can meet the dates of a trip. */
export function canAddEventToRoute(event: AppEvent | null | undefined, today = new Date()): event is AppEvent {
  if (!eventHasRouteCoordinates(event)) return false;
  const lastDay = toDateInputValue(event.eventEndDate) || toDateInputValue(event.eventDate);
  return lastDay >= toDateInputValue(today);
}

/**
 * The first day of the event inside the trip, and the day the trip starts. A trip without dates of its
 * own keeps the ones that the wizard offers: an event on other days needs the person to pick them first.
 */
function eventDateInTrip(event: AppEvent, trip: Trip | undefined): { date: string; tripStart: string } {
  const tripStart = resolveTripStartDate(trip);
  const tripEnd = resolveTripEndDate(trip) || tripStart;
  const eventStart = event.eventDate?.slice(0, 10);
  const eventEnd = event.eventEndDate?.slice(0, 10) ?? eventStart;
  if (!tripStart || !tripEnd || !eventStart || !eventEnd) throw new Error("EVENT_DATE_MISSING");
  const date = eventStart > tripStart ? eventStart : tripStart;
  if (date > eventEnd || date > tripEnd) throw new Error(trip?.startDate ? "EVENT_OUTSIDE_TRIP" : "EVENT_DATE_MISSING");
  return { date, tripStart };
}

/**
 * Outside the planner no trip is open: take the one whose dates include the event, else the active one.
 * A trip of others whose route this person may not change does not count.
 */
export function tripForEvent(event: AppEvent, trips: Trip[], activeTripId: string | null): string | null {
  const fits = trips.filter((trip) => {
    if (trip.permissions?.can_edit_route === false) return false;
    try {
      return Boolean(eventDateInTrip(event, trip));
    } catch {
      return false;
    }
  });
  return (fits.find((trip) => trip.id === activeTripId) ?? fits[0])?.id ?? activeTripId;
}

function clockMinutes(value: string | undefined): number | null {
  const match = value?.match(/^(\d{1,2}):(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * Where an event belongs in the route: always among the stops of its own day. With a known time it
 * stands by the clock. Without one `nearestIndex`, the best place on the map, may choose a neighbour
 * of that day, and the event takes over its time.
 */
export function eventRouteSlot(
  stops: Array<Pick<RouteStop, "day" | "time">>,
  day: number,
  eventTime: string | undefined,
  nearestIndex?: number,
): { index: number; time: string } {
  const later = stops.findIndex((stop) => stop.day > day);
  const dayEnd = later < 0 ? stops.length : later;
  let dayStart = dayEnd;
  while (dayStart > 0 && stops[dayStart - 1]!.day === day) dayStart -= 1;

  const known = eventTime?.match(/\b([01]\d|2[0-3]):([0-5]\d)\b/)?.[0];
  if (!known && nearestIndex !== undefined && dayEnd > dayStart) {
    const index = Math.min(Math.max(nearestIndex, dayStart), dayEnd);
    const neighbour = stops[index > dayStart ? index - 1 : index]!;
    if (clockMinutes(neighbour.time) != null) return { index, time: neighbour.time };
  }
  const time = known ?? "12:00";
  const minutes = clockMinutes(time)!;
  let index = dayStart;
  while (index < dayEnd && (clockMinutes(stops[index]!.time) ?? 0) <= minutes) index += 1;
  return { index, time };
}

/** Create a custom geographic stop and let the route API rebuild the calendar.
 * An event is NOT a location_catalog row and must never use addLocationSelection. */
export async function addCalendarEventToTrip(event: AppEvent, tripId: string): Promise<void> {
  if (!eventHasRouteCoordinates(event)) throw new Error("EVENT_COORDINATES_MISSING");
  const trip = useTripsStore.getState().trips.find((item) => item.id === tripId);
  const { date, tripStart } = eventDateInTrip(event, trip);

  const dayNumber = (key: string) => {
    const [year, month, day] = key.split("-").map(Number);
    return Date.UTC(year!, month! - 1, day!);
  };
  const day = Math.max(1, Math.round((dayNumber(date) - dayNumber(tripStart)) / 86400000) + 1);
  await ensureTripOnServer(tripId);
  await saveRouteEdit(tripId, null, (route) => {
    const stops = route.stops ?? [];
    if (stops.some((stop) => (stop.tags ?? []).some((tag) => tag?.id === `route-event:${event.id}`))) {
      throw new Error("EVENT_ALREADY_ADDED");
    }
    const { index, time } = eventRouteSlot(stops, day, event.eventTime);
    const stop: RouteStop = {
      id: `route-event-${event.id}`,
      type: "custom",
      day,
      time,
      name: event.title,
      description: event.description,
      image: event.image,
      coordinates: [Number(event.latitude), Number(event.longitude)],
      tags: [{ id: `route-event:${event.id}`, labelKey: "tripWorkspace.calendar.types.activity" }],
      source: "user-choice",
    };
    const nextStops = [...stops.slice(0, index), stop, ...stops.slice(index)];
    const byPair = new Map((route.legs ?? []).map((leg) => [`${leg.fromStopId}:${leg.toStopId}`, leg]));
    const preferredTransport = trip?.creationState?.transport?.preferredTransport;
    const nextLegs: RouteLeg[] = nextStops.slice(0, -1).map((current, i) => {
      const next = nextStops[i + 1]!;
      return byPair.get(`${current.id}:${next.id}`) ?? {
        id: `event-leg-${current.id}-${next.id}`,
        fromStopId: current.id,
        toStopId: next.id,
        mode: defaultLegMode(current.coordinates, next.coordinates, preferredTransport),
        duration: "—",
        distance: "—",
      };
    });
    return { stops: nextStops, legs: nextLegs };
  });
  dispatchItineraryUpdated(tripId);
  await useTripsStore.getState().syncTrip(tripId).catch(() => undefined);
}
