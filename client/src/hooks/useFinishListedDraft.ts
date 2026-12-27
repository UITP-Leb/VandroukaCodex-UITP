import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { TripLocationSelection } from "@/hooks/useTripWorkspaceSections";
import { api } from "@/lib/apiClient";
import { saveOnboardingRoute } from "@/lib/materializeOnboardingRoute";
import { routePointLimitFromError } from "@/lib/routePointLimit";
import { showToast } from "@/lib/toast";
import { isOnboardingCreationState, isTripListedInDashboard } from "@/lib/tripList";
import { useAuthStore } from "@/store/authStore";
import { useTripsStore } from "@/store/tripsStore";

const inFlight = new Set<string>();

/**
 * A trip whose wizard was left on the summary is already among the trips of its organizer. Opening
 * it from there is the end of the wizard: the chosen places become the route, and the trip can no
 * longer be taken for a draft.
 */
export function useFinishListedDraft(tripId: string): void {
  const { t, i18n } = useTranslation();
  const userId = useAuthStore((s) => s.user?.id);
  const isUnfinished = useTripsStore((s) => {
    const trip = s.trips.find((item) => item.id === tripId);
    return Boolean(
      trip && userId && trip.ownerId === userId && isOnboardingCreationState(trip.creationState) && isTripListedInDashboard(trip),
    );
  });

  useEffect(() => {
    if (!isUnfinished || inFlight.has(tripId)) return;
    const { getTripById, patchCreationState } = useTripsStore.getState();
    const trip = getTripById(tripId);
    const answers = trip?.creationState;
    if (!answers) return;
    inFlight.add(tripId);
    void (async () => {
      const [route, places] = await Promise.all([
        api.get<{ stops?: unknown[] }>(`/trips/${tripId}/route`),
        api.get<{ selected?: Pick<TripLocationSelection, "addedBy">[] }>(`/trips/${tripId}/locations`),
      ]);
      // What friends have added since does not mean that the places of the wizard are saved.
      const isOnlyOfFriends = trip.members.length > 1 && !places.selected?.some((place) => place.addedBy === userId);
      if (!route.stops?.length || isOnlyOfFriends) {
        const save = (chosen: unknown[]) => saveOnboardingRoute(
          tripId,
          { ...answers, routePlanning: { ...answers.routePlanning, selectedRouteStops: chosen } },
          i18n.language,
        );
        const chosen = answers.routePlanning.selectedRouteStops;
        let max: number | null = null;
        const saved = await save(chosen).catch((error) => {
          max = routePointLimitFromError(error);
          if (max === null) throw error;
          return save(chosen.slice(0, max));
        });
        max ??= saved?.maxPoints ?? null;
        // The places that fit the plan are kept; the person is told why the rest is missing.
        if (max !== null) showToast.error(t("tripWorkspace.locations.freeRoutePointLimit", { max }));
      }
      await patchCreationState(tripId, { onboardingCompleted: true });
    })()
      .catch((error) => console.warn("[trip workspace] unfinished trip was not completed", error))
      .finally(() => inFlight.delete(tripId));
  }, [i18n.language, isUnfinished, t, tripId, userId]);
}
