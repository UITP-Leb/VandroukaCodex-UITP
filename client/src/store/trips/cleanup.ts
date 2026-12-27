/** Leftovers of unfinished trips and of deleted accounts. */
import { api } from "../../lib/apiClient";
import { isUnfinishedTripShell } from "../../lib/tripList";
import { isPhantomTripMember } from "../../lib/tripMembers";
import type { Trip, TripMember } from "../../types/trip";
import { getAuthUserId } from "./session";

export async function prunePhantomMembers(tripId: string, ownerId: string | undefined, members: TripMember[]) {
  const userId = getAuthUserId();
  if (!userId || ownerId !== userId) return members;
  const phantoms = members.filter(isPhantomTripMember);
  if (!phantoms.length) return members;
  await Promise.all(
    phantoms.map((m) => api.delete(`/trips/${tripId}/members/${m.id}`).catch(() => undefined))
  );
  return members.filter((m) => !isPhantomTripMember(m));
}

/** Unfinished trips that the lists leave out. They stay on the server. */
export function shellTripIdsToHide(trips: Trip[], keepTripId: string | null): string[] {
  return trips
    .filter((trip) => trip.id !== keepTripId && isUnfinishedTripShell(trip))
    .map((trip) => trip.id);
}
