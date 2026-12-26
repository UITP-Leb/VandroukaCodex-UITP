import { haversineKm } from "./routeGeo";

/** Notify route / calendar / locations views to refetch backend itinerary data. */
export function dispatchItineraryUpdated(tripId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("trip-route-updated", { detail: { tripId } }));
  window.dispatchEvent(new CustomEvent("trip-calendar-updated", { detail: { tripId } }));
}

/** Match a route stop to a catalog location id: by its exact name, or else by the nearest place. */
export function matchCatalogLocationId(
  stop: { name: string; coordinates: [number, number] },
  catalog: Array<{ id: string; name: string; coordinates: [number, number] }>
): string | null {
  const normalized = stop.name.trim().toLowerCase();
  const sameName = catalog.find((place) => place.name.trim().toLowerCase() === normalized);
  if (sameName) return sameName.id;

  const eps = 0.02;
  const [stopLat, stopLng] = stop.coordinates;
  let nearest: { id: string; km: number } | null = null;
  for (const place of catalog) {
    const [lat, lng] = place.coordinates;
    if (Math.abs(lat - stopLat) >= eps || Math.abs(lng - stopLng) >= eps) continue;
    const km = haversineKm(stopLat, stopLng, lat, lng);
    if (!nearest || km < nearest.km) nearest = { id: place.id, km };
  }
  return nearest?.id ?? null;
}
