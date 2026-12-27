import { saveLocationSelections, type TripLocationSelection } from "@/hooks/useTripWorkspaceSections";
import type {
  RouteServiceStopSelection,
  RouteStop as OnboardingRouteStop,
} from "@/onboarding/onboardingTypes";
import {
  buildRoutePointsFromCatalog,
  catalogToRoutePlaceInput,
  fetchCatalogLocationsByIds,
} from "@/lib/catalogLocations";
import {
  buildRoutePlanFromPlaces,
  syncLocationSelectionsToRoute,
  type RouteEnhancementOptions,
  type RoutePlaceInput,
} from "@/lib/tripLocationRouteSync";
import type { Trip } from "@/store/tripsStore";
import type { RouteLeg, RouteStop } from "@/types/tripRoute";
import { api } from "@/lib/apiClient";
import { ensureTripOnServer } from "@/lib/ensureTripWorkspaceTrip";
import { dispatchItineraryUpdated } from "@/lib/tripItineraryEvents";
import type { ServiceStopPlaceInput } from "@/lib/routeServicePlaces";
import { fetchLegacyPlaces, localizedText, type LegacyPlace } from "@/lib/placeDirectory";
import { routePointLimitFromError } from "@/lib/routePointLimit";
import { tripDurationDays } from "@/lib/tripTravelDates";
import type { TripCreationState } from "@/types/tripCreationState";

function parseOnboardingStops(stops: unknown[]): OnboardingRouteStop[] {
  return stops
    .map((raw) => {
      if (!raw || typeof raw !== "object") return null;
      const record = raw as Record<string, unknown>;
      const placeId =
        typeof record.placeId === "string"
          ? record.placeId
          : typeof record.id === "string"
            ? record.id
            : null;
      const order = typeof record.order === "number" ? record.order : 0;
      if (!placeId) return null;
      return { placeId, order };
    })
    .filter((stop): stop is OnboardingRouteStop => stop != null)
    .sort((a, b) => a.order - b.order);
}

export async function onboardingStopsToCatalogPlaces(
  stops: unknown[],
): Promise<Awaited<ReturnType<typeof fetchCatalogLocationsByIds>>> {
  const ids = parseOnboardingStops(stops).map((stop) => stop.placeId);
  const places = await fetchCatalogLocationsByIds(ids);
  const order = new Map(ids.map((id, index) => [id, index]));
  return places.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

function legacyToRoutePlaceInput(place: LegacyPlace, locale = "ru"): RoutePlaceInput {
  return {
    id: place.id,
    name: localizedText(place.names, locale),
    description: localizedText(place.descriptions, locale),
    coordinates: place.coordinates,
    image: place.image,
  };
}

function legacyToRoutePoint(place: LegacyPlace, locale = "ru"): Trip["routePoints"][number] {
  return {
    id: place.id,
    name: localizedText(place.names, locale),
    coordinates: place.coordinates,
    description: localizedText(place.descriptions, locale),
    estimatedTime: localizedText(place.visitTimes, locale),
  };
}

async function hasPersistedRoute(tripId: string, expectedStops: number): Promise<boolean> {
  const data = await api.get<{ stops?: RouteStop[] }>(`/trips/${tripId}/route`, {
    retry: true,
    timeoutMs: 25000,
  });
  return Array.isArray(data.stops) && data.stops.length >= expectedStops;
}

type SavedWizardPlaces = {
  /** The trip has places or own points that did not come from the wizard. */
  hasOthers: boolean;
  savedIds: string[];
  /** What the plan allows, when for that reason not every chosen place was saved. */
  maxPoints: number | null;
};

/**
 * Makes the chosen places the wizard's part of the trip instead of those of an earlier attempt.
 * A friend may have joined while the wizard was still open: what they have added stays.
 */
export async function saveWizardPlaces(tripId: string, chosenIds: string[]): Promise<SavedWizardPlaces> {
  const [{ selected = [] }, { stops = [] }] = await Promise.all([
    api.get<{ selected?: TripLocationSelection[] }>(`/trips/${tripId}/locations`, { retry: true }),
    api.get<{ stops?: RouteStop[] }>(`/trips/${tripId}/route`, { retry: true }),
  ]);
  const others = selected.filter((place) => place.source !== "onboarding").map((place) => place.id);
  const ownPoints = stops.filter((stop) => stop.type === "custom").length;
  const hasOthers = others.length + ownPoints > 0;
  const ids = chosenIds.filter((id) => !others.includes(id));
  const save = (added: string[]) => saveLocationSelections(tripId, [...others, ...added], "onboarding");
  try {
    await save(ids);
    return { hasOthers, savedIds: chosenIds, maxPoints: null };
  } catch (error) {
    const max = routePointLimitFromError(error);
    // Too many chosen places are refused in the open. Here the room is taken by what is in the trip already.
    if (max === null || !hasOthers || chosenIds.length > max) throw error;
    const fitting = ids.slice(0, Math.max(0, max - others.length - ownPoints));
    if (fitting.length > 0) await save(fitting);
    return {
      hasOthers,
      savedIds: chosenIds.filter((id) => others.includes(id) || fitting.includes(id)),
      maxPoints: fitting.length < ids.length ? max : null,
    };
  }
}

export async function materializeOnboardingRoute(
  tripId: string,
  stops: unknown[],
  options?: RouteEnhancementOptions & {
    locale?: string;
    selectedServiceStops?: RouteServiceStopSelection[];
  },
): Promise<{
  routePoints: Trip["routePoints"];
  plan: { stops: RouteStop[]; legs: RouteLeg[] };
  maxPoints?: number | null;
} | null> {
  const orderedStops = parseOnboardingStops(stops);
  const orderedIds = orderedStops.map((stop) => stop.placeId);
  if (orderedIds.length === 0) return null;

  const catalogPlaces = await onboardingStopsToCatalogPlaces(stops);
  const catalogById = new Map(catalogPlaces.map((place) => [place.id, place]));
  const legacyPlaces = await fetchLegacyPlaces(orderedIds.filter((id) => !catalogById.has(id)));
  const legacyById = new Map(legacyPlaces.map((place) => [place.id, place]));

  const routePlaces = orderedIds.flatMap((id) => {
    const catalogPlace = catalogById.get(id);
    if (catalogPlace) return [catalogToRoutePlaceInput(catalogPlace, options?.locale)];
    const legacyPlace = legacyById.get(id);
    return legacyPlace ? [legacyToRoutePlaceInput(legacyPlace, options?.locale)] : [];
  });
  if (routePlaces.length === 0) return null;

  const tripDays = options?.tripDays ?? 3;
  // Only explicitly selected service points may enter the route. Older trips
  // used to auto-resolve nearby lodging/food; that behavior is intentionally
  // removed so the platform never manufactures route points for the user.
  const allowedAnchors = new Set(orderedIds);
  const serviceInputs: ServiceStopPlaceInput[] = (options?.selectedServiceStops ?? [])
    .filter((selection) => {
      const [lat, lng] = selection.coordinates;
      return (
        allowedAnchors.has(selection.anchorId) &&
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        lat !== 0 &&
        lng !== 0
      );
    })
    .map((selection) => ({
      ...selection,
      type: selection.kind === "lodging" ? "accommodation" : "restaurant",
    }));

  // Merge service inputs into routePlaces (attractions first, then services)
  const allPlaces: RoutePlaceInput[] = [...routePlaces, ...serviceInputs];
  const routeOptions = {
    ...options,
    includeServicePlaceholders: false,
  };

  const catalogLocationIds = routePlaces
    .filter((place) => catalogById.has(place.id))
    .map((place) => place.id);
  const plan = buildRoutePlanFromPlaces(allPlaces, tripDays, routeOptions);
  const routePoints = orderedIds.flatMap((id) => {
    const catalogPlace = catalogById.get(id);
    if (catalogPlace) return buildRoutePointsFromCatalog([catalogPlace], options?.locale);
    const legacyPlace = legacyById.get(id);
    return legacyPlace ? [legacyToRoutePoint(legacyPlace, options?.locale)] : [];
  });

  await ensureTripOnServer(tripId);
  if (catalogLocationIds.length > 0) {
    const saved = await saveWizardPlaces(tripId, catalogLocationIds);
    if (saved.hasOthers) {
      // The server has put the chosen places into the route of the trip. A route made here would replace it.
      dispatchItineraryUpdated(tripId);
      return {
        routePoints: routePoints.filter((point) => saved.savedIds.includes(point.id)),
        plan,
        maxPoints: saved.maxPoints,
      };
    }
  }
  await syncLocationSelectionsToRoute(tripId, allPlaces, tripDays, routeOptions);

  let persisted = await hasPersistedRoute(tripId, routePlaces.length).catch(() => false);
  if (!persisted) {
    await syncLocationSelectionsToRoute(tripId, allPlaces, tripDays, routeOptions);
    persisted = await hasPersistedRoute(tripId, routePlaces.length).catch(() => false);
  }
  if (!persisted) {
    throw new Error("Onboarding route was not persisted");
  }

  dispatchItineraryUpdated(tripId);

  return {
    routePoints,
    plan,
  };
}

/** Turns the answers of the wizard into the saved route of the trip. Repeating it is safe. */
export function saveOnboardingRoute(
  tripId: string,
  answers: Pick<
    TripCreationState,
    | "selectedFriends"
    | "emailInvites"
    | "budgetMode"
    | "budgetAmount"
    | "budgetCurrency"
    | "budgetAllocation"
    | "travelDates"
    | "routePlanning"
    | "transport"
  >,
  locale: string,
) {
  const { travelDates } = answers;
  const start = (travelDates.departureDate ?? travelDates.startDate)?.slice(0, 10) ?? "";
  const end = (travelDates.returnDate ?? travelDates.endDate)?.slice(0, 10) ?? "";
  return materializeOnboardingRoute(tripId, answers.routePlanning.selectedRouteStops, {
    tripDays: tripDurationDays(start, end),
    locale,
    travelerCount: 1 + answers.selectedFriends.length + answers.emailInvites.length,
    budgetAmount: answers.budgetMode === "no-limit" ? 0 : answers.budgetAmount,
    budgetCurrency: answers.budgetCurrency,
    budgetAllocation: answers.budgetAllocation,
    selectedServiceStops: [],
    startDate: start || undefined,
    endDate: end || undefined,
    preferredTransport: answers.transport.preferredTransport,
  });
}
