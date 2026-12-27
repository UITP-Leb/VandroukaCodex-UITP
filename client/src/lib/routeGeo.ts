export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

type GeoPlace = { id: string; coordinates: [number, number] };

/** Greedy nearest-neighbor chain; without a known start it begins at the first place. */
function nearestChain<T extends GeoPlace>(places: T[], start: [number, number] | null, maxStops: number): T[] {
  const pool = [...places];
  const chain: T[] = [];
  let current = start ?? places[0]?.coordinates;
  while (current && chain.length < maxStops && pool.length > 0) {
    let best = 0;
    let bestKm = Infinity;
    pool.forEach((place, index) => {
      const km = haversineKm(current![0], current![1], place.coordinates[0], place.coordinates[1]);
      if (km < bestKm) {
        bestKm = km;
        best = index;
      }
    });
    const [next] = pool.splice(best, 1);
    chain.push(next!);
    current = next!.coordinates;
  }
  return chain;
}

/** Orders the stops from the departure. The wished places get their seats before the nearest ones. */
export function orderPlacesFromDeparture<T extends GeoPlace>(
  places: T[],
  start: [number, number] | null,
  maxStops: number,
  wishedIds: string[] = []
): { route: T[]; recommended: T[] } {
  const wished = places.filter((place) => wishedIds.includes(place.id)).slice(0, maxStops);
  const others = places.filter((place) => !wished.includes(place));
  const route = nearestChain([...wished, ...nearestChain(others, start, maxStops - wished.length)], start, maxStops);
  const recommended = places.filter((place) => !route.includes(place));
  if (start) {
    const km = (place: T) => haversineKm(start[0], start[1], place.coordinates[0], place.coordinates[1]);
    recommended.sort((a, b) => km(a) - km(b));
  }
  return { route, recommended };
}
