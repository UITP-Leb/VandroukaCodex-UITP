import { useTripsStore } from "@/store/tripsStore";

/** Whoever leaves or deletes the trip in this tab needs a moment to get to the list. */
export const LEAVE_MS = 1_500;

/** The server said that the trip is over for this person: check it, and the trip disappears here too. */
export async function leaveEndedTrip(tripId: string): Promise<void> {
  const { getTripById, syncTrip } = useTripsStore.getState();
  if (getTripById(tripId)) await syncTrip(tripId);
}
