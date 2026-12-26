/** Choosing a place of the trip for oneself while other members may be doing the same. */
import {
  addLocationSelection,
  removeLocationSelection,
  updateLocationSelection,
  type TripLocationSelection,
} from "@/hooks/useTripWorkspaceSections";
import { api, ApiError } from "@/lib/apiClient";
import type { Trip } from "@/store/tripsStore";

type OwnChoice = {
  tripId: string;
  placeId: string;
  /** Missing in old trips without participant ids: then the place is chosen for the whole group. */
  membershipId: string | null | undefined;
  /** The place as the page knows it. */
  selection?: TripLocationSelection;
  trip: Pick<Trip, "members"> | undefined;
};

/** Who goes to the place. Old places name nobody: there it is the member who added them. */
export function placeAssignments(
  selection: Pick<TripLocationSelection, "addedBy" | "assignedMembershipIds">,
  trip: Pick<Trip, "members"> | undefined,
): string[] {
  if (selection.assignedMembershipIds.length > 0) return selection.assignedMembershipIds;
  const membershipId = selection.addedBy
    ? trip?.members?.find((member) => member.id === selection.addedBy)?.membershipId
    : undefined;
  return membershipId ? [membershipId] : [];
}

async function applyChoice(choice: OwnChoice, chosen: boolean, selection: TripLocationSelection | undefined) {
  const { tripId, placeId, membershipId } = choice;
  if (!selection) {
    if (chosen) await addLocationSelection(tripId, placeId, "manual", membershipId ? [membershipId] : undefined);
    return;
  }
  const assigned = placeAssignments(selection, choice.trip);
  const isMine = membershipId ? assigned.includes(membershipId) : true;
  if (chosen) {
    if (isMine || !membershipId) return;
    await updateLocationSelection(tripId, selection.selectionId, {
      revision: selection.revision,
      assignedMembershipIds: [...assigned, membershipId],
    });
    return;
  }
  if (!isMine && assigned.length > 0) return;
  const remaining = membershipId ? assigned.filter((id) => id !== membershipId) : [];
  if (remaining.length === 0) {
    await removeLocationSelection(tripId, selection.selectionId, selection.revision);
  } else {
    await updateLocationSelection(tripId, selection.selectionId, {
      revision: selection.revision,
      assignedMembershipIds: remaining,
    });
  }
}

/** When the place was changed by somebody else meanwhile, repeats the choice once on its current state. */
export async function saveOwnChoice(choice: OwnChoice, chosen: boolean): Promise<void> {
  const loadCurrent = async () => {
    const { selected } = await api.get<{ selected: TripLocationSelection[] }>(`/trips/${choice.tripId}/locations`);
    return selected.find((item) => item.id === choice.placeId);
  };
  // A place shown as chosen without its details has not been loaded yet.
  const known = choice.selection ?? (chosen ? undefined : await loadCurrent());
  try {
    await applyChoice(choice, chosen, known);
  } catch (error) {
    const isOutdated = error instanceof ApiError && (error.status === 409 || error.body?.code === "ACTIVITY_NOT_FOUND");
    if (!isOutdated) throw error;
    await applyChoice(choice, chosen, await loadCurrent());
  }
}
