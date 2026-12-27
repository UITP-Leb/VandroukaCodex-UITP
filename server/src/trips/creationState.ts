import { z } from "zod";
import { query, queryOne, withTransaction } from "../db.js";
import { toDateKey } from "../lib/dates.js";
import { MAX_TRIP_DAYS, inclusiveTripDays, strictIsoDate } from "../lib/strictTripDates.js";
import { exceedsBudgetCap } from "./budgetCurrency.js";

export const budgetAllocationSchema = z.object({
  transport: z.number(),
  stay: z.number(),
  food: z.number(),
  fun: z.number(),
});

export const departureLocationSchema = z.object({
  label: z.string(),
  city: z.string(),
  country: z.string(),
  source: z.string(),
  lat: z.number().optional(),
  lng: z.number().optional(),
});

export const travelDatesSchema = z.object({
  departureDate: z.string().nullable(),
  returnDate: z.string().nullable(),
  flexibleDates: z.boolean(),
});

export const routePlanningSchema = z.object({
  routeInitialized: z.boolean().optional().default(false),
  selectedRouteStops: z.array(z.unknown()),
  servicePlaceIds: z.array(z.string()).optional().default([]),
  recommendedPlaceIds: z.array(z.string()),
  dismissedSuggestedPlaceIds: z.array(z.string().max(160)).max(1000).optional().default([]),
  dismissedSuggestedEventIds: z.array(z.string().max(160)).max(1000).optional().default([]),
  /** The answers the wizard built the route from and whether the person changed it afterwards. */
  routeBasis: z.string().max(1000).optional(),
  routeEdited: z.boolean().optional(),
  selectedPlaceModalId: z.string().nullable(),
  lastAlesyaQuery: z.string(),
});

export const transportSchema = z.object({
  preferredTransport: z.string(),
  segments: z.array(z.unknown()),
});

export const tripCreationStateSchema = z.object({
  onboardingCompleted: z.boolean().optional(),
  step: z.string(),
  tripType: z.string().nullable(),
  /** How many people the trip is planned for, when it was stated before anybody joined. */
  travelers: z.number().int().min(1).optional(),
  selectedFriends: z.array(z.unknown()),
  emailInvites: z.array(z.unknown()),
  budgetMode: z.string(),
  budgetAmount: z.number(),
  budgetCurrency: z.enum(["BYN", "RUB", "USD", "EUR"]),
  budgetAllocation: budgetAllocationSchema,
  departureLocation: departureLocationSchema,
  selectedTripGoal: z.string(),
  selectedTripGoals: z.array(z.string()).optional(),
  customTripGoal: z.string().default(""),
  travelDates: travelDatesSchema,
  routePlanning: routePlanningSchema,
  transport: transportSchema,
});

export type TripCreationState = z.infer<typeof tripCreationStateSchema>;

/** Real dates, not "in a week": a new trip must not move to the next day every day. */
function dateInDays(days: number): string {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return toDateKey(date);
}

export function defaultTripCreationState(
  overrides: Partial<TripCreationState> = {}
): TripCreationState {
  return tripCreationStateSchema.parse({
    onboardingCompleted: false,
    step: "placeholder",
    tripType: null,
    selectedFriends: [],
    emailInvites: [],
    budgetMode: "use-budget",
    budgetAmount: 3500,
    budgetCurrency: "BYN",
    budgetAllocation: {
      transport: 30,
      stay: 45,
      food: 15,
      fun: 10,
    },
    departureLocation: {
      label: "Minsk, Belarus",
      city: "Minsk",
      country: "Belarus",
      source: "default",
      lat: 53.9006,
      lng: 27.559,
    },
    selectedTripGoal: "culture",
    selectedTripGoals: ["culture"],
    customTripGoal: "",
    travelDates: {
      departureDate: dateInDays(7),
      returnDate: dateInDays(14),
      flexibleDates: false,
    },
    routePlanning: {
      routeInitialized: false,
      selectedRouteStops: [],
      servicePlaceIds: [],
      recommendedPlaceIds: [],
      dismissedSuggestedPlaceIds: [],
      dismissedSuggestedEventIds: [],
      selectedPlaceModalId: null,
      lastAlesyaQuery: "",
    },
    transport: {
      preferredTransport: "car",
      segments: [],
    },
    ...overrides,
  });
}

function deepMerge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const prev = out[key];
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      prev !== null &&
      typeof prev === "object" &&
      !Array.isArray(prev)
    ) {
      out[key] = deepMerge(prev as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** The trip has left the wizard, so a wizard draft can no longer be saved into it. */
export class OnboardingAlreadyCompletedError extends Error {
  readonly code = "ONBOARDING_ALREADY_COMPLETED";

  constructor() {
    super("The trip has already been created");
  }
}

/** The trip cannot be planned with these answers. */
export class ImpossibleTripAnswersError extends Error {
  constructor(readonly code: "TRIP_ANSWERS_INVALID" | "TRIP_TOO_LONG" = "TRIP_ANSWERS_INVALID") {
    super("The dates or the budget of the trip are not possible");
  }
}

/** Only what is sent now is judged: a trip saved earlier with an odd value still opens and can be edited. */
function assertPossibleAnswers(sent: Record<string, unknown>, next: TripCreationState): void {
  const sendsBudget = sent.budgetAmount !== undefined || sent.budgetCurrency !== undefined;
  const { departureDate, returnDate } = next.travelDates;
  const tripDays = strictIsoDate(departureDate) && strictIsoDate(returnDate) ? inclusiveTripDays(departureDate, returnDate) : 1;
  if (
    (sendsBudget && (next.budgetAmount < 0 || exceedsBudgetCap(next.budgetAmount, next.budgetCurrency))) ||
    (sent.travelDates !== undefined && tripDays < 1)
  ) {
    throw new ImpossibleTripAnswersError();
  }
  if (sent.travelDates !== undefined && tripDays > MAX_TRIP_DAYS) throw new ImpossibleTripAnswersError("TRIP_TOO_LONG");
}

export function mergeCreationState(
  current: TripCreationState,
  patch: Record<string, unknown>
): TripCreationState {
  const base: Record<string, unknown> = { ...current };
  if (patch.departureLocation && typeof patch.departureLocation === "object" && "label" in patch.departureLocation) {
    // Another place never keeps the coordinates of the previous one.
    base.departureLocation = { ...current.departureLocation, lat: undefined, lng: undefined };
  }
  const merged = deepMerge(base, patch);
  if (current.onboardingCompleted === true) {
    // The wizard saves its draft with an explicit `false`: a tab left open must not
    // reopen a finished trip and write its old answers over it.
    if (patch.onboardingCompleted === false) throw new OnboardingAlreadyCompletedError();
    merged.onboardingCompleted = true;
  }
  return tripCreationStateSchema.parse(merged);
}

export function parseCreationState(raw: unknown): TripCreationState | null {
  const parsed = tripCreationStateSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Whom the organizer invited in the wizard is the organizer's to know: everybody else gets only the number of people. */
export function creationStateForRole(state: TripCreationState, role: string | undefined): TripCreationState {
  if (role === "organizer") return state;
  const withoutDetails = (people: unknown[]) => people.map(() => ({}));
  return {
    ...state,
    selectedFriends: withoutDetails(state.selectedFriends),
    emailInvites: withoutDetails(state.emailInvites),
  };
}

/** Load creation state; initialize default JSON when column is null. */
export async function ensureTripCreationState(tripId: string): Promise<TripCreationState> {
  const row = await queryOne<{ creation_state_json: unknown }>(
    "SELECT creation_state_json FROM trips WHERE id = $1",
    [tripId]
  );
  if (!row) throw new Error("Trip not found");

  const existing = parseCreationState(row.creation_state_json);
  if (existing) return existing;

  const created = defaultTripCreationState();
  // A concurrent PATCH/PUT may have saved a real state after the SELECT.
  // Compare-and-set avoids resetting that state from a stale GET initializer.
  const seed = await queryOne<{ creation_state_json: unknown }>(
    `UPDATE trips
     SET creation_state_json = $1::jsonb, updated_at = now()
     WHERE id = $2 AND coalesce(creation_state_json, 'null'::jsonb) = coalesce($3::jsonb, 'null'::jsonb)
     RETURNING creation_state_json`,
    [JSON.stringify(created), tripId, row.creation_state_json == null ? null : JSON.stringify(row.creation_state_json)]
  );
  if (seed) return created;
  const latest = await queryOne<{ creation_state_json: unknown }>(
    "SELECT creation_state_json FROM trips WHERE id = $1",
    [tripId]
  );
  const concurrent = parseCreationState(latest?.creation_state_json);
  if (concurrent) return concurrent;
  throw new Error("Trip creation state changed concurrently; retry");
}

export async function saveTripCreationState(
  tripId: string,
  state: TripCreationState
): Promise<TripCreationState> {
  const normalized = tripCreationStateSchema.parse(state);
  assertPossibleAnswers(normalized, normalized);
  const updated = await query<{ id: string }>(
    `UPDATE trips SET creation_state_json = $1::jsonb, updated_at = now()
     WHERE id = $2 AND ($3 OR creation_state_json -> 'onboardingCompleted' IS DISTINCT FROM 'true'::jsonb)
     RETURNING id`,
    [JSON.stringify(normalized), tripId, normalized.onboardingCompleted === true]
  );
  if (!updated[0]) throw new OnboardingAlreadyCompletedError();
  return normalized;
}

/** Atomically merges a partial onboarding update under a trip row lock.
 * Concurrent PATCH requests no longer merge from the same stale snapshot.
 * Full PUT replacements remain last-write-wins until revision preconditions
 * are wired through every existing client; do not claim PUT concurrency safety.
 */
export async function patchTripCreationState(
  tripId: string,
  patch: Record<string, unknown>
): Promise<TripCreationState> {
  return withTransaction(async (client) => {
    const locked = await client.query<{ creation_state_json: unknown }>(
      "SELECT creation_state_json FROM trips WHERE id = $1 FOR UPDATE",
      [tripId]
    );
    if (!locked.rows[0]) throw new Error("Trip not found");
    const current = parseCreationState(locked.rows[0].creation_state_json) ?? defaultTripCreationState();
    const merged = mergeCreationState(current, patch);
    assertPossibleAnswers(patch, merged);
    await client.query(
      "UPDATE trips SET creation_state_json = $1::jsonb, updated_at = now() WHERE id = $2",
      [JSON.stringify(merged), tripId]
    );
    return merged;
  });
}
