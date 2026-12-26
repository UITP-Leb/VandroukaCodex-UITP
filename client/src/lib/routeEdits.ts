/** Saving one change of a route that other members may be changing at the same time. */
import { api, ApiError } from "@/lib/apiClient";
import type { RouteLeg, RouteStop } from "@/types/tripRoute";

export type SavedRoute = { stops: RouteStop[]; legs: RouteLeg[]; revision?: string };
type RouteContent = Pick<SavedRoute, "stops" | "legs">;

const MAX_ATTEMPTS = 3;

function currentRouteFrom(error: unknown): SavedRoute | null {
  if (!(error instanceof ApiError) || error.body?.code !== "ROUTE_REVISION_CONFLICT") return null;
  return (error.body.route as SavedRoute | undefined) ?? null;
}

/**
 * Applies `edit` to the route as it is on the server and saves it. When somebody else has saved the
 * route since it was loaded, the same edit is applied to their version. `edit` throws when it no
 * longer makes sense there, for example because its stop is gone. Pass null when the route is not
 * loaded: an unknown route must never be replaced by a part of it.
 */
export async function saveRouteEdit(
  tripId: string,
  loaded: SavedRoute | null | undefined,
  edit: (route: SavedRoute) => RouteContent | Promise<RouteContent>,
): Promise<SavedRoute> {
  let route = loaded ?? (await api.get<SavedRoute>(`/trips/${tripId}/route`));
  for (let attempt = 1; ; attempt += 1) {
    const { stops, legs } = await edit(route);
    try {
      return await api.put<SavedRoute>(`/trips/${tripId}/route`, { stops, legs, revision: route.revision });
    } catch (error) {
      const current = currentRouteFrom(error);
      if (!current || attempt >= MAX_ATTEMPTS) throw error;
      route = current;
    }
  }
}

/** The stop an edit is about. Throws when another member has already removed it. */
export function requireStop(route: RouteContent, stopId: string): RouteStop {
  const stop = route.stops.find((item) => item.id === stopId);
  if (!stop) throw new Error("ROUTE_STOP_GONE");
  return stop;
}
