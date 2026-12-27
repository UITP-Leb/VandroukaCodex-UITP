import type { Coordinates } from "@/lib/mapApi";
import type { RouteLeg, RouteLegMode, RouteStop } from "@/types/tripRoute";
import { haversineKm } from "@/lib/routeGeo";
import { estimateTransportMetrics } from "@/lib/transportEstimator";

export const ORIGIN_STOP_ID = "__trip_origin__";

/** The number of a stop, the same in the list and on the map. The departure point has none. */
export function routeStopNumbers(stops: RouteStop[]): Map<string, number> {
  const numbered = stops.filter((stop) => stop.id !== ORIGIN_STOP_ID && stop.type !== "free-day");
  return new Map(numbered.map((stop, index) => [stop.id, index + 1]));
}

export const PLACEHOLDER_LEG_DURATION = "45 мин";
export const PLACEHOLDER_LEG_DISTANCE = "50 км";

const MINSK_COORDINATES: [number, number] = [53.9006, 27.559];
const MINSK_NAMES = new Set(["минск", "мінск", "minsk", "明斯克"]);

export function isPlaceholderLegMetrics(leg: RouteLeg): boolean {
  return leg.duration === PLACEHOLDER_LEG_DURATION && leg.distance === PLACEHOLDER_LEG_DISTANCE;
}

export function formatRouteDistance(meters: number, locale: string): string {
  if (meters < 1000) {
    const rounded = Math.round(meters);
    return locale.startsWith("ru") ? `${rounded} м` : `${rounded} m`;
  }
  const exactKm = meters / 1000;
  const km = exactKm < 10 ? exactKm.toFixed(1) : Math.round(exactKm);
  return locale.startsWith("ru") ? `${km} км` : `${km} km`;
}

export function formatRouteDuration(seconds: number, locale: string): string {
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    if (minutes === 0) return locale.startsWith("ru") ? `${hours} ч` : `${hours} h`;
    return locale.startsWith("ru")
      ? `${hours} ч ${minutes} мин`
      : `${hours} h ${minutes} min`;
  }
  return locale.startsWith("ru") ? `${minutes} мин` : `${minutes} min`;
}

export async function computeLegMetrics(
  from: Coordinates,
  to: Coordinates,
  mode: RouteLegMode,
  locale: string
): Promise<{ duration: string; distance: string; via?: string; source: string; estimated: true } | null> {
  // ETA is intentionally timetable/API independent. External routing may still be
  // used by the map for geometry, but it never determines the number shown to the user.
  const estimate = estimateTransportMetrics(from, to, mode);
  if (!estimate) return null;
  return {
    duration: `≈${formatRouteDuration(estimate.durationMinutes * 60, locale)}`,
    distance: `≈${formatRouteDistance(estimate.distanceKm * 1000, locale)}`,
    via: estimate.via,
    source: estimate.source,
    estimated: true,
  };
}

export async function enrichRouteLegsWithRouting(
  stops: RouteStop[],
  legs: RouteLeg[],
  locale: string
): Promise<RouteLeg[]> {
  const stopById = new Map(stops.map((stop) => [stop.id, stop]));
  const enriched = await Promise.all(
    legs.map(async (leg) => {
      const from = stopById.get(leg.fromStopId);
      const to = stopById.get(leg.toStopId);
      if (!from || !to) return leg;

      // Only the numbers are worked out here: the transport of a leg is what the trip has saved.
      const metrics = await computeLegMetrics(
        { lat: from.coordinates[0], lon: from.coordinates[1] },
        { lat: to.coordinates[0], lon: to.coordinates[1] },
        leg.mode,
        locale
      );
      if (!metrics) return leg;

      return { ...leg, duration: metrics.duration, distance: metrics.distance, via: metrics.via };
    })
  );
  return enriched;
}

/** Null when the typed place was not found on the map: nothing may be measured from another town instead. */
export function resolveDepartureCoordinates(
  departure: { label?: string; city?: string; source?: string; lat?: number; lng?: number }
): [number, number] | null {
  if (Number.isFinite(departure.lat) && Number.isFinite(departure.lng)) return [departure.lat!, departure.lng!];
  // Older trips keep the default start, which is Minsk, without coordinates.
  const city = (departure.city || departure.label?.split(",")[0] || "").trim().toLowerCase();
  return departure.source === "default" || MINSK_NAMES.has(city) ? MINSK_COORDINATES : null;
}

export function preferredTransportToLegMode(preferred?: string | null): RouteLegMode {
  switch (preferred) {
    case "train":
      return "train";
    case "bus":
      return "bus";
    case "mixed":
      return "transit";
    default:
      return "drive";
  }
}

/** Transport for two stops nobody has linked yet: a short hop on foot, the rest as the trip prefers. */
export function defaultLegMode(
  from: [number, number],
  to: [number, number],
  preferredTransport?: string | null
): RouteLegMode {
  const km = haversineKm(from[0], from[1], to[0], to[1]);
  return km > 0 && km <= 2 ? "walk" : preferredTransportToLegMode(preferredTransport);
}

export function buildOriginStop(
  departure: { label: string; city?: string; source?: string; lat?: number; lng?: number },
  title: string,
  description = departure.label
): RouteStop | null {
  const coordinates = resolveDepartureCoordinates(departure);
  if (!coordinates) return null;
  return {
    id: ORIGIN_STOP_ID,
    type: "start",
    day: 0,
    time: "",
    name: title,
    description,
    coordinates,
    tags: [],
    showStart: false,
  };
}

export interface OriginLegSegment {
  mode: RouteLegMode;
  duration: string;
  distance: string;
  via?: string;
}

export async function buildOriginLegSegments(
  origin: RouteStop,
  firstStop: RouteStop,
  locale: string,
  options?: {
    preferredTransport?: string | null;
  }
): Promise<OriginLegSegment[]> {
  const from = { lat: origin.coordinates[0], lon: origin.coordinates[1] };
  const to = { lat: firstStop.coordinates[0], lon: firstStop.coordinates[1] };

  const straightLineKm = haversineKm(from.lat, from.lon, to.lat, to.lon);
  const mode: RouteLegMode =
    Number.isFinite(straightLineKm) && straightLineKm > 0 && straightLineKm <= 2
      ? "walk"
      : preferredTransportToLegMode(options?.preferredTransport);
  const metrics =
    (await computeLegMetrics(from, to, mode, locale)) ?? {
      duration: "—",
      distance: "—",
    };

  return [{ mode, ...metrics }];
}
