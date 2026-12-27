/** What a trip really has, apart from what the creation wizard only suggested. */
import { DEFAULT_TRIP_CREATION_STATE, type TripCreationState } from "@/types/tripCreationState";
import type { Trip } from "@/types/trip";

export interface TripBudget {
  amount: number;
  currency: string;
}

/**
 * The limit of the trip, `null` without one. The amount in the creation state is only what the
 * wizard suggested or saved once: it does not follow the budget page.
 */
export function tripBudget(trip: Trip): TripBudget | null {
  const wizard = trip.creationState;
  const isZeroEntered = wizard?.budgetMode === "use-budget" && wizard.budgetAmount === 0;
  if (!(trip.totalBudget > 0) && !isZeroEntered) return null;
  return { amount: trip.totalBudget || 0, currency: trip.currency ?? wizard?.budgetCurrency ?? "BYN" };
}

const DEFAULT_GOAL = DEFAULT_TRIP_CREATION_STATE.selectedTripGoal;

/** The answers of the wizard. A group made without it keeps the defaults of the form, which nobody chose. */
export function wizardAnswers(trip: Trip): TripCreationState | undefined {
  const state = trip.creationState;
  const isUntouched = state?.departureLocation?.source === "default"
    && !state.routePlanning?.routeInitialized
    && state.routePlanning?.routeBasis === undefined
    && !state.routePlanning?.selectedRouteStops?.length
    && (state.selectedTripGoals?.length ?? 0) <= 1
    && (state.selectedTripGoal || DEFAULT_GOAL) === DEFAULT_GOAL
    && !state.customTripGoal?.trim();
  return isUntouched ? undefined : state;
}

/** Every chosen goal; trips made before several could be chosen have only the single one. */
export function tripGoals(trip: Trip): string[] {
  const answers = wizardAnswers(trip);
  const goals = answers?.selectedTripGoals?.length ? answers.selectedTripGoals : [answers?.selectedTripGoal];
  return [...new Set(goals.map((goal) => goal?.trim()).filter((goal): goal is string => Boolean(goal)))];
}

export interface NamedStop {
  /** The id of the place, when it is a known one. */
  id?: string;
  name?: string;
}

/**
 * The stops of a trip as far as the browser has them. The first list that is there wins: the lists
 * name the same places differently, so together they would count them twice.
 */
export function knownTripStops(trip: Trip): NamedStop[] {
  if (trip.routePoints?.length) return trip.routePoints;
  if (trip.route?.points?.length) return trip.route.points.map(({ name }) => ({ name }));
  const planned = (trip.creationState?.routePlanning?.selectedRouteStops ?? []) as Array<
    { placeId?: string; name?: string; title?: string; label?: string } | null
  >;
  return planned.flatMap((stop) =>
    stop && typeof stop === "object" ? [{ id: stop.placeId, name: stop.name ?? stop.title ?? stop.label }] : []
  );
}

/** Names of the stops for Alesya, one per place. */
export function knownTripStopNames(trip: Trip): string[] {
  return [...new Set(knownTripStops(trip).map((stop) => stop.name?.trim()).filter((name): name is string => Boolean(name)))];
}
