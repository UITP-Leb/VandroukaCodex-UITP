import { useEffect } from "react";
import { useTranslation } from "react-i18next";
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
    const answers = getTripById(tripId)?.creationState;
    if (!answers) return;
    inFlight.add(tripId);
    void (async () => {
      const route = await api.get<{ stops?: unknown[] }>(`/trips/${tripId}/route`);
      if (!route.stops?.length) {
        const save = (places: unknown[]) => saveOnboardingRoute(
          tripId,
          { ...answers, routePlanning: { ...answers.routePlanning, selectedRouteStops: places } },
          i18n.language,
        );
        const chosen = answers.routePlanning.selectedRouteStops;
        await save(chosen).catch(async (error) => {
          const max = routePointLimitFromError(error);
          if (max === null) throw error;
          // The places that fit the plan are kept; the person is told why the rest is missing.
          await save(chosen.slice(0, max));
          showToast.error(t("tripWorkspace.locations.freeRoutePointLimit", { max }));
        });
      }
      await patchCreationState(tripId, { onboardingCompleted: true });
    })()
      .catch((error) => console.warn("[trip workspace] unfinished trip was not completed", error))
      .finally(() => inFlight.delete(tripId));
  }, [i18n.language, isUnfinished, t, tripId]);
}
