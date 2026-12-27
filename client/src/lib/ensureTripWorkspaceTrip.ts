import type { Trip } from "@/store/tripsStore";
import { useTripsStore } from "@/store/tripsStore";
import { useAuthStore } from "@/store/authStore";
import { api } from "@/lib/apiClient";
import { DEFAULT_TRIP_CREATION_STATE } from "@/types/tripCreationState";
import { sanitizeTripMembers } from "@/lib/tripMembers";

const promotePromises = new Map<string, Promise<void>>();

/** Await server registration of a trip that was started in this browser before persisting route/locations. */
export async function ensureTripOnServer(tripId: string): Promise<void> {
  const auth = useAuthStore.getState();
  if (!auth.isAuthenticated || auth.isGuest) return;

  const trip = useTripsStore.getState().getTripById(tripId);
  if (!trip || trip.ownerId) return;

  const inFlight = promotePromises.get(tripId);
  if (inFlight) return inFlight;

  const promise = (async () => {
    await useTripsStore.getState().syncTrip(tripId);
    if (useTripsStore.getState().getTripById(tripId)?.ownerId) return;

    await api.post(`/trips`, {
      id: tripId,
      name: trip.name,
      description: trip.description ?? "",
    });
    await useTripsStore.getState().syncTrip(tripId);
  })();

  promotePromises.set(tripId, promise);
  try {
    await promise;
  } finally {
    promotePromises.delete(tripId);
  }
}

function createLocalTrip(tripId: string, existing?: Trip | null): Trip {
  const now = new Date().toISOString();
  return {
    id: tripId,
    name: existing?.name ?? "Новая поездка",
    description: existing?.description ?? "",
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    aiMessages: existing?.aiMessages ?? [],
    route: existing?.route ?? null,
    groupMessages: existing?.groupMessages ?? [],
    routePoints: existing?.routePoints ?? [],
    totalBudget: existing?.totalBudget ?? 0,
    bookings: existing?.bookings ?? [],
    participantIds: existing?.ownerId ? (existing.participantIds ?? []) : [],
    members: existing?.ownerId ? sanitizeTripMembers(existing.members ?? []) : [],
    pendingInvites: existing?.pendingInvites ?? [],
    tasks: existing?.tasks ?? [],
    liveLocations: existing?.liveLocations ?? [],
    activityVotes: existing?.activityVotes ?? {},
    itinerary: existing?.itinerary ?? {},
    startDate: existing?.startDate,
    endDate: existing?.endDate,
    workspaceMode: existing?.workspaceMode ?? "solo",
    creationState: existing?.creationState ?? { ...DEFAULT_TRIP_CREATION_STATE },
  };
}

/**
 * Makes the opened trip the active one. Only a guest, whose trips live in this browser, gets an
 * empty trip for an unknown id: a signed-in person gets the trip or the refusal from the server.
 */
export function activateWorkspaceTrip(tripId: string): void {
  const { getTripById, setActiveTrip } = useTripsStore.getState();
  setActiveTrip(tripId);

  if (!useAuthStore.getState().isGuest || getTripById(tripId)) return;
  const newTrip = createLocalTrip(tripId);
  useTripsStore.setState((state) => ({ trips: [...state.trips, newTrip] }));
}
