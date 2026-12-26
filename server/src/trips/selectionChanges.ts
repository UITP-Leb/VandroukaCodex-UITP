import { lockTrip, type DbClient } from "../db.js";
import type { TripRow } from "../db/types.js";
import { ActivitySelectionError, releaseMemberSelectionsInTx } from "./activitySelections.js";
import { resolveTripBudgetCurrency, syncRouteEntryFeesToBudget } from "./budgetSync.js";
import { touchTrip } from "./onboarding.js";
import { applySelectionChangeToRouteInTx, selectedCatalogIdsInTx } from "./routeFromSelections.js";

type BudgetTrip = Pick<TripRow, "currency" | "creation_state_json">;

/**
 * Chosen places, the route, the calendar and entry fees in the budget change
 * together or not at all. Call it inside runInTransaction and notify the group
 * after the commit.
 */
export async function changeSelectionsInTx<T extends { changed: boolean; position?: number }>(
  client: DbClient,
  tripId: string,
  trip: BudgetTrip,
  change: (client: DbClient) => Promise<T>
): Promise<T> {
  if (!(await lockTrip(client, tripId))) {
    throw new ActivitySelectionError(404, "TRIP_NOT_FOUND", "Trip not found");
  }
  const before = await selectedCatalogIdsInTx(client, tripId);
  const outcome = await change(client);
  if (outcome.changed) {
    await applySelectionChangeToRouteInTx(client, tripId, {
      before,
      after: await selectedCatalogIdsInTx(client, tripId),
      position: outcome.position,
    });
    await touchTrip(tripId);
    await syncRouteEntryFeesToBudget(tripId, resolveTripBudgetCurrency(trip));
  }
  return outcome;
}

/**
 * A person who has left the trip no longer takes part in its places. Call it after their
 * membership is gone, so that entry fees are split among those who stay. True when places changed.
 */
export async function releaseMemberPlacesInTx(
  client: DbClient,
  input: { tripId: string; membershipId: string; actorUserId: string | null }
): Promise<boolean> {
  const trip = await client.query<BudgetTrip>("SELECT currency, creation_state_json FROM trips WHERE id = $1", [
    input.tripId,
  ]);
  if (!trip.rows[0]) return false;
  const { changed } = await changeSelectionsInTx(client, input.tripId, trip.rows[0], async () => ({
    changed: await releaseMemberSelectionsInTx(client, input),
  }));
  return changed;
}
