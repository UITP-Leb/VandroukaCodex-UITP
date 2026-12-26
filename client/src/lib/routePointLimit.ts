import { ApiError } from "@/lib/apiClient";

/** How many places the plan allows when the server refused the route for that reason, otherwise null. */
export function routePointLimitFromError(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.body?.code !== "ROUTE_POINT_LIMIT") return null;
  const value = Number(error.body?.maxRoutePoints ?? 5);
  return Number.isFinite(value) && value > 0 ? value : 5;
}
