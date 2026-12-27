import type { Trip } from "@/store/tripsStore";
import type { TripCreationState } from "@/types/tripCreationState";

function hasTripDashboardContent(trip: Trip): boolean {
  if (trip.startDate || trip.endDate) return true;
  if (trip.locationPreviews?.length) return true;
  if (trip.route?.points?.length) return true;
  // Other people already share this trip: it must never look like an empty leftover.
  if ((trip.members?.length ?? 0) > 1 || trip.pendingInvites?.length) return true;
  return false;
}

/** Trip is visible on My Trips and in trip pickers only after onboarding is finished. */
export function isTripListedInDashboard(trip: Trip): boolean {
  const cs = trip.creationState;
  if (!cs) return true;
  if (cs.onboardingCompleted === true) return true;
  // Only the organizer continues the wizard: whoever joined meanwhile has to find the trip here.
  const role = trip.permissions?.role;
  if (role && role !== "organizer") return true;
  // Never show a draft marked explicitly unfinished, even after dates are entered.
  if (cs.onboardingCompleted === false && cs.tripType != null && cs.step !== "placeholder") return false;
  // Trips with real content created outside onboarding (chat, quick create).
  if (hasTripDashboardContent(trip)) return true;
  // Legacy trips that finished the wizard before onboardingCompleted existed.
  if (cs.onboardingCompleted !== false && cs.step === "placeholder") return true;
  // In-progress onboarding (including summary before "Open planner").
  return false;
}

export function getListedTrips(trips: Trip[]): Trip[] {
  return trips.filter(isTripListedInDashboard);
}

/**
 * Empty trip shells that never got past creation. The lists hide them, but the browser does not
 * delete them: chat, expenses and tasks are not part of the list, so it cannot tell they are empty.
 */
export function isUnfinishedTripShell(trip: Trip): boolean {
  if (isTripListedInDashboard(trip)) return false;
  if (isOnboardingCreationState(trip.creationState)) return false;
  return true;
}

/** The newest own draft. A friend's unfinished trip belongs to the friend and is never continued here. */
export function findIncompleteOnboardingDraft(trips: Trip[], userId: string): Trip | undefined {
  return trips
    .filter((trip) =>
      trip.ownerId === userId && isOnboardingCreationState(trip.creationState) && !isTripListedInDashboard(trip))
    .sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    )[0];
}

export function isOnboardingCreationState(cs: TripCreationState | undefined): boolean {
  // Missing marker is a legacy trip, not an authorization to overwrite its name.
  if (!cs || cs.onboardingCompleted !== false) return false;
  if (cs.tripType == null) return false;
  if (cs.onboardingCompleted !== false && cs.step === "placeholder") return false;
  return true;
}
