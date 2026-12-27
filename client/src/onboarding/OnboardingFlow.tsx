"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { convertBudgetAmount, convertToEur } from "@/lib/currencyRates";
import { useAuthStore } from "@/store/authStore";
import { useTripsStore } from "@/store/tripsStore";
import { useSubscriptionStore } from "@/store/subscriptionStore";
import type { TripCreationState } from "@/types/tripCreationState";
import type { Trip } from "@/types/trip";
import { Loader } from "@/components/ui";
import { showToast } from "@/lib/toast";
import { OnboardingLayout } from "./OnboardingLayout";
import { TripTypeStep } from "./TripTypeStep";
import { InviteFriendsStep } from "./InviteFriendsStep";
import { BudgetStep } from "./BudgetStep";
import { DepartureStep } from "./DepartureStep";
import { TripGoalStep } from "./TripGoalStep";
import { DatesStep } from "./DatesStep";
import { TransportStep } from "./TransportStep";
import { TripSummaryStep } from "./TripSummaryStep";
import type {
  OnboardingStep,
  TripType,
  OnboardingEmailInvite,
  OnboardingParticipant,
  BudgetMode,
  BudgetCurrency,
  BudgetAllocation,
  DepartureLocation,
  TripGoal,
  TravelDates,
  OnboardingState,
  RoutePlanningState,
  TransportState,
} from "./onboardingTypes";
import { DEFAULT_DEPARTURE, DEFAULT_TRAVEL_DATES } from "./onboardingTypes";
import { useOnboardingInvites } from "./useOnboardingInvites";
import { findIncompleteOnboardingDraft, isOnboardingCreationState, isTripListedInDashboard } from "@/lib/tripList";
import {
  clearOnboardingDraft,
  isSameOnboardingVisit,
  markOnboardingOpen,
  readOnboardingDraft,
  writeOnboardingDraft,
} from "@/lib/onboardingDraft";
import { categoryLimitsFromAllocation } from "@/lib/budgetAllocation";
import { departureCity } from "@/lib/departureLabel";
import { saveOnboardingRoute, saveWizardPlaces } from "@/lib/materializeOnboardingRoute";
import { saveTripBudget } from "@/hooks/useTripWorkspaceSections";
import { saveRouteEdit } from "@/lib/routeEdits";
import { routePointLimitFromError } from "@/lib/routePointLimit";
import { tripDurationDays } from "@/lib/tripTravelDates";
import { RoutePlanningStep } from "./RoutePlanningStep";
import { loadPlaceNames, placeName } from "@/lib/placeDirectory";
import { catalogCleanName } from "@/lib/catalogLocations";
import { track as trackAnalytics } from "@/analytics";
import { api, ApiError } from "@/lib/apiClient";

const TOTAL_STEPS = 9;
/** Without an answer about earlier drafts the wizard opens with what this browser knows. */
const RESTORE_WAIT_MS = 10_000;

const STEP_MAP: Record<OnboardingStep, { num: number; labelKey: string }> = {
  tripType:      { num: 1, labelKey: "onboarding.stepLabelTripType" },
  inviteFriends: { num: 2, labelKey: "onboarding.stepLabelInviteFriends" },
  budget:        { num: 3, labelKey: "onboarding.stepLabelBudget" },
  departure:     { num: 4, labelKey: "onboarding.stepLabelDeparture" },
  tripGoal:      { num: 5, labelKey: "onboarding.stepLabelTripGoal" },
  dates:         { num: 6, labelKey: "onboarding.stepLabelDates" },
  routePlanning: { num: 7, labelKey: "onboarding.stepLabelRoutePlanning" },
  transport:     { num: 8, labelKey: "onboarding.stepLabelTransport" },
  placeholder:   { num: 9, labelKey: "onboarding.stepLabelPlaceholder" },
};

const DEFAULT_ALLOCATION: BudgetAllocation = {
  transport: 30,
  stay: 45,
  food: 15,
  fun: 10,
};

function isTravelDateRangeValid(dates: TravelDates): boolean {
  const startIso = dates.departureDate ?? dates.startDate;
  const endIso = dates.returnDate ?? dates.endDate;
  if (!startIso || !endIso) return false;
  const start = new Date(`${startIso}T00:00:00`);
  const end = new Date(`${endIso}T00:00:00`);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return start.getTime() >= today.getTime() && end.getTime() >= start.getTime();
}

const errorCode = (error: unknown) => (error instanceof ApiError ? error.body?.code : undefined);

/** The trip was finished in another tab or on another device: nothing here may be saved into it. */
const isAlreadyCompleted = (error: unknown) => errorCode(error) === "ONBOARDING_ALREADY_COMPLETED";

const DEFAULT_ROUTE_PLANNING: RoutePlanningState = {
  routeInitialized: false,
  selectedRouteStops: [],
  servicePlaceIds: [],
  selectedServiceStops: [],
  recommendedPlaceIds: [],
  routeBasis: "",
  routeEdited: false,
  dismissedSuggestedPlaceIds: [],
  dismissedSuggestedEventIds: [],
  selectedPlaceModalId: null,
  lastAlesyaQuery: "",
};

const DEFAULT_TRANSPORT: TransportState = {
  preferredTransport: "car",
  segments: [],
};

function toCreationState(state: OnboardingState): TripCreationState {
  const startDate = state.travelDates.departureDate ?? state.travelDates.startDate;
  const endDate = state.travelDates.returnDate ?? state.travelDates.endDate;
  return {
    onboardingCompleted: false,
    step: state.step,
    tripType: state.tripType,
    selectedFriends: state.selectedFriends,
    emailInvites: state.emailInvites,
    budgetMode: state.budgetMode,
    budgetAmount: state.budgetAmount,
    budgetCurrency: state.budgetCurrency,
    budgetAllocation: state.budgetAllocation,
    departureLocation: {
      label: state.departureLocation.label,
      city: state.departureLocation.city ?? "",
      country: state.departureLocation.country ?? "",
      source: state.departureLocation.source,
      lat: state.departureLocation.lat,
      lng: state.departureLocation.lng,
    },
    selectedTripGoal: state.selectedTripGoal,
    selectedTripGoals: state.selectedTripGoals,
    customTripGoal: state.customTripGoal,
    travelDates: {
      ...state.travelDates,
      startDate,
      endDate,
      departureDate: startDate,
      returnDate: endDate,
    },
    routePlanning: state.routePlanning,
    transport: state.transport,
  };
}

/** A trip is named after its first stop; a failed lookup leaves a readable id. */
async function loadTripNamePlace(state: OnboardingState): Promise<void> {
  const firstStopId = state.routePlanning.selectedRouteStops[0]?.placeId;
  if (firstStopId) await loadPlaceNames([firstStopId]).catch(() => undefined);
}

const GOAL_LABEL_KEYS: Record<TripGoal, string> = {
  culture:  "onboarding.tripGoalCulture",
  castles:  "onboarding.tripGoalCastles",
  nature:   "onboarding.tripGoalNature",
  gastro:   "onboarding.tripGoalGastro",
  active:   "onboarding.tripGoalActive",
  family:   "onboarding.tripGoalFamily",
};

function buildTripName(state: OnboardingState, locale: string, t: TFunction) {
  const firstStopId = state.routePlanning.selectedRouteStops[0]?.placeId;
  if (firstStopId) {
    return t("onboarding.tripNameFromPlace", { place: placeName(firstStopId, locale) });
  }
  const city = departureCity(state.departureLocation, t) || t("onboarding.countryFallback");
  const customGoal = state.customTripGoal.trim();
  const goalLabel = customGoal || t(GOAL_LABEL_KEYS[state.selectedTripGoal] || GOAL_LABEL_KEYS.culture);
  return t("onboarding.tripNameFromGoal", { city, goal: goalLabel });
}

function buildTripDescription(_state: OnboardingState) {
  return "";
}

function shouldPersistOnboarding(snapshot: OnboardingState) {
  return snapshot.tripType != null;
}

function onboardingStateFromCreation(cs: TripCreationState): OnboardingState {
  return {
    step: (cs.step as OnboardingStep) ?? "tripType",
    tripType: cs.tripType as TripType | null,
    selectedFriends: cs.selectedFriends as OnboardingParticipant[],
    emailInvites: cs.emailInvites as OnboardingEmailInvite[],
    budgetMode: cs.budgetMode as BudgetMode,
    budgetAmount: cs.budgetAmount,
    budgetCurrency: cs.budgetCurrency,
    budgetAllocation: cs.budgetAllocation,
    departureLocation: {
      label: cs.departureLocation.label,
      city: cs.departureLocation.city || undefined,
      country: cs.departureLocation.country || undefined,
      source: cs.departureLocation.source as DepartureLocation["source"],
      lat: cs.departureLocation.lat,
      lng: cs.departureLocation.lng,
    },
    selectedTripGoal: cs.selectedTripGoal as TripGoal,
    selectedTripGoals: ((cs.selectedTripGoals?.length ? cs.selectedTripGoals : [cs.selectedTripGoal]) as TripGoal[]),
    customTripGoal: typeof cs.customTripGoal === "string" ? cs.customTripGoal : "",
    travelDates: {
      ...cs.travelDates,
      startDate: cs.travelDates.startDate ?? cs.travelDates.departureDate,
      endDate: cs.travelDates.endDate ?? cs.travelDates.returnDate,
      departureDate: cs.travelDates.departureDate ?? cs.travelDates.startDate ?? null,
      returnDate: cs.travelDates.returnDate ?? cs.travelDates.endDate ?? null,
    },
    routePlanning: {
      ...DEFAULT_ROUTE_PLANNING,
      ...(cs.routePlanning as Partial<RoutePlanningState>),
      selectedServiceStops: cs.routePlanning.selectedServiceStops ?? [],
    },
    transport: cs.transport as TransportState,
  };
}

const DEFAULT_STATE: OnboardingState = {
  step: "tripType",
  tripType: null,
  selectedFriends: [],
  emailInvites: [],
  budgetMode: "use-budget",
  budgetAmount: 3500,
  budgetCurrency: "BYN",
  budgetAllocation: { ...DEFAULT_ALLOCATION },
  departureLocation: { ...DEFAULT_DEPARTURE },
  selectedTripGoal: "culture",
  selectedTripGoals: ["culture"],
  customTripGoal: "",
  travelDates: { ...DEFAULT_TRAVEL_DATES },
  routePlanning: { ...DEFAULT_ROUTE_PLANNING },
  transport: { ...DEFAULT_TRANSPORT },
};

function onboardingStateFromLocal(saved: Partial<OnboardingState>): OnboardingState {
  return {
    ...DEFAULT_STATE,
    ...saved,
    budgetAllocation: { ...DEFAULT_STATE.budgetAllocation, ...saved.budgetAllocation },
    // One answer: a place that was not found must not get the coordinates of the default start.
    departureLocation: saved.departureLocation ?? { ...DEFAULT_STATE.departureLocation },
    travelDates: { ...DEFAULT_STATE.travelDates, ...saved.travelDates },
    routePlanning: { ...DEFAULT_STATE.routePlanning, ...saved.routePlanning },
    transport: { ...DEFAULT_STATE.transport, ...saved.transport },
    selectedTripGoals: saved.selectedTripGoals?.length
      ? saved.selectedTripGoals
      : [saved.selectedTripGoal ?? DEFAULT_STATE.selectedTripGoal],
  };
}

/** Which unfinished trip the wizard continues for this person; null starts a new one. */
function findDraftToContinue(userId: string, isSameVisit: boolean): {
  trip: Trip | null;
  tripId: string | null;
  state: OnboardingState;
  isSaved: boolean;
} | null {
  const { trips, getTripById } = useTripsStore.getState();
  const local = readOnboardingDraft(userId);
  if (local?.state.tripType != null) {
    const trip = local.draftTripId ? getTripById(local.draftTripId) : null;
    const isEnded = trip != null && (
      (trip.ownerId != null && trip.ownerId !== userId) ||
      trip.creationState?.onboardingCompleted === true ||
      // It is already among the person's trips, so "new trip" means another one.
      (isTripListedInDashboard(trip) && !isSameVisit)
    );
    if (!isEnded) {
      // The saved copy may be newer: the draft can be continued on another device.
      const server = local.saved && isOnboardingCreationState(trip?.creationState) ? trip?.creationState : undefined;
      return {
        trip,
        tripId: local.draftTripId,
        state: server ? onboardingStateFromCreation(server) : onboardingStateFromLocal(local.state),
        isSaved: server != null,
      };
    }
    clearOnboardingDraft();
  }
  const trip = findIncompleteOnboardingDraft(trips, userId);
  if (!trip?.creationState) return null;
  return { trip, tripId: trip.id, state: onboardingStateFromCreation(trip.creationState), isSaved: true };
}

export function OnboardingFlow() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isHydrated = useAuthStore((s) => s.isHydrated);
  const userId = useAuthStore((s) => s.user?.id);
  const checkSessionExpiry = useAuthStore((s) => s.checkSessionExpiry);
  const initializeAuth = useAuthStore((s) => s.initializeAuth);
  const loginAsDevUser = useAuthStore((s) => s.loginAsDevUser);
  const createTrip = useTripsStore((s) => s.createTrip);
  const fetchTrips = useTripsStore((s) => s.fetchTrips);
  const updateTrip = useTripsStore((s) => s.updateTrip);
  const patchCreationState = useTripsStore((s) => s.patchCreationState);
  const canAccessAlesya = useSubscriptionStore((s) => s.features.canAccessAlesya);
  const loadSubscription = useSubscriptionStore((s) => s.loadSubscription);

  const [state, setState] = useState<OnboardingState>(DEFAULT_STATE);
  const [draftTripId, setDraftTripId] = useState<string | null>(null);
  const draftTripIdRef = useRef<string | null>(null);
  const createDraftPromiseRef = useRef<Promise<string> | null>(null);
  const validatedDraftIdsRef = useRef<Set<string>>(new Set());
  const invalidDraftIdsRef = useRef<Set<string>>(new Set());
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const lastSavedStateRef = useRef("");
  const isCompletingRef = useRef(false);
  /** The trip has left the wizard: this page only waits to be closed. */
  const isFinishedRef = useRef(false);
  const restoredForRef = useRef<string | null>(null);
  const [isDraftReady, setIsDraftReady] = useState(false);
  const [isSameVisit] = useState(isSameOnboardingVisit);
  const [areDatesPassed, setAreDatesPassed] = useState(false);
  const [maxRoutePoints, setMaxRoutePoints] = useState<number | null>(null);
  /** The amount as the person typed it: every currency is converted from it, not from the last result. */
  const typedBudgetRef = useRef<{ amount: number; currency: BudgetCurrency } | null>(null);
  const [isOpeningPlanner, setIsOpeningPlanner] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);
  const [subscriptionResolved, setSubscriptionResolved] = useState(false);
  const stepViewedAtRef = useRef(Date.now());
  const onboardingStartedRef = useRef(false);

  useEffect(() => {
    draftTripIdRef.current = draftTripId;
  }, [draftTripId]);

  useEffect(() => {
    if (!isHydrated) return;
    if (!isAuthenticated) {
      setSubscriptionResolved(true);
      return;
    }
    let cancelled = false;
    setSubscriptionResolved(false);
    void loadSubscription()
      .then(() => {
        if (!cancelled) setMaxRoutePoints(useSubscriptionStore.getState().features.maxRoutePoints);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setSubscriptionResolved(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, isHydrated, loadSubscription]);

  useEffect(() => {
    checkSessionExpiry();
    void initializeAuth();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isHydrated || isAuthenticated) return;
    if (process.env.NODE_ENV === "development") {
      void loginAsDevUser();
      return;
    }
    router.replace("/auth?redirect=/onboarding");
  }, [isHydrated, isAuthenticated, loginAsDevUser, router]);

  const invalidateDraftTrip = useCallback((tripId: string) => {
    validatedDraftIdsRef.current.delete(tripId);
    invalidDraftIdsRef.current.add(tripId);
    if (draftTripIdRef.current === tripId) {
      draftTripIdRef.current = null;
      setDraftTripId(null);
    }
  }, []);

  const openFinishedTrip = useCallback((tripId: string) => {
    isFinishedRef.current = true;
    clearOnboardingDraft();
    showToast.info(t("onboarding.tripAlreadyCreated"));
    router.push(`/dashboard/trip/${tripId}`);
  }, [router, t]);

  const ensureDraftTrip = useCallback(async (snapshot: OnboardingState) => {
    const candidateId = draftTripIdRef.current;
    if (candidateId && !invalidDraftIdsRef.current.has(candidateId)) {
      if (validatedDraftIdsRef.current.has(candidateId)) return candidateId;
      try {
        const candidate = await api.get<{
          owner_id?: string;
          creationState?: TripCreationState;
          creation_state?: TripCreationState;
        }>(`/trips/${candidateId}`);
        const serverCreation = candidate.creationState ?? candidate.creation_state;
        // Only an own unfinished draft may be written to: not a friend's trip, not an old one.
        if (candidate.owner_id === userId && serverCreation?.onboardingCompleted === false) {
          validatedDraftIdsRef.current.add(candidateId);
          return candidateId;
        }
        if (candidate.owner_id === userId && serverCreation?.onboardingCompleted === true) {
          throw new ApiError(409, "The trip has already been created", { code: "ONBOARDING_ALREADY_COMPLETED" });
        }
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error;
      }
      invalidateDraftTrip(candidateId);
    }

    if (!createDraftPromiseRef.current) {
      createDraftPromiseRef.current = createTrip(buildTripName(snapshot, i18n.language, t), buildTripDescription(snapshot))
        .then((tripId) => {
          validatedDraftIdsRef.current.add(tripId);
          draftTripIdRef.current = tripId;
          setDraftTripId(tripId);
          return tripId;
        })
        .finally(() => {
          createDraftPromiseRef.current = null;
        });
    }
    return createDraftPromiseRef.current;
  }, [createTrip, i18n.language, invalidateDraftTrip, t, userId]);

  const runWithDraftTrip = useCallback(async <T,>(
    snapshot: OnboardingState,
    action: (tripId: string) => Promise<T>,
  ): Promise<T> => {
    let tripId = await ensureDraftTrip(snapshot);
    try {
      return await action(tripId);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      invalidateDraftTrip(tripId);
      tripId = await ensureDraftTrip(snapshot);
      return action(tripId);
    }
  }, [ensureDraftTrip, invalidateDraftTrip]);

  const invites = useOnboardingInvites({ state, setState, draftTripId, draftTripIdRef, runWithDraftTrip });
  const { syncInvites, invitesSettled, rememberInvited, forgetInvites, removeFriends } = invites;

  useEffect(markOnboardingOpen, []);

  useEffect(() => {
    if (!isHydrated || !isAuthenticated || !userId || restoredForRef.current === userId) return;
    restoredForRef.current = userId;
    const waited = new Promise((resolve) => window.setTimeout(resolve, RESTORE_WAIT_MS));
    void Promise.race([fetchTrips(), waited]).catch(() => undefined).then(() => {
      const draft = findDraftToContinue(userId, isSameVisit);
      if (draft) {
        const { travelDates, step } = draft.state;
        // A trip that waited too long would end up in the past.
        const needsDates = STEP_MAP[step].num >= STEP_MAP.dates.num && !isTravelDateRangeValid(travelDates);
        const restored = needsDates ? { ...draft.state, step: "dates" as const } : draft.state;
        draftTripIdRef.current = draft.tripId;
        setDraftTripId(draft.tripId);
        setState(restored);
        setAreDatesPassed(needsDates && Boolean(travelDates.departureDate ?? travelDates.startDate));
        if (draft.isSaved) lastSavedStateRef.current = JSON.stringify(draft.state);
        if (draft.trip) rememberInvited(draft.trip);
      }
      setIsDraftReady(true);
    });
  }, [fetchTrips, isAuthenticated, isHydrated, isSameVisit, rememberInvited, userId]);

  const keepLocalDraft = useCallback((draft: OnboardingState, tripId: string | null) => {
    if (!userId || isFinishedRef.current) return;
    const saved = JSON.stringify(draft) === lastSavedStateRef.current;
    writeOnboardingDraft({ userId, state: draft, draftTripId: tripId, saved });
  }, [userId]);

  const latestStateRef = useRef(state);
  useEffect(() => {
    latestStateRef.current = state;
    if (isDraftReady && !isCompletingRef.current) keepLocalDraft(state, draftTripId);
  }, [draftTripId, isDraftReady, keepLocalDraft, state]);

  const updateDraftTrip = useCallback(async (tripId: string, updates: Partial<Trip>) => {
    try {
      await updateTrip(tripId, updates);
    } catch (error) {
      if (errorCode(error) !== "TRIP_DATES_ROUTE_CONFLICT") throw error;
      // Stops of an unsuccessful finish or of a friend who has joined do not fit the new dates.
      const lastDay = tripDurationDays(updates.startDate?.slice(0, 10) ?? "", updates.endDate?.slice(0, 10) ?? "");
      await saveRouteEdit(tripId, null, ({ stops, legs }) => ({
        stops: stops.map((stop) => ({ ...stop, day: Math.min(Math.max(stop.day, 1), lastDay) })),
        legs,
      }));
      await updateTrip(tripId, updates);
    }
  }, [updateTrip]);

  const saveSnapshot = useCallback(async (snapshot: OnboardingState, options?: { completing?: boolean }) => {
    await loadTripNamePlace(snapshot);
    if (!isAuthenticated || !shouldPersistOnboarding(snapshot) || isFinishedRef.current) return null;
    if (isCompletingRef.current && !options?.completing) return null;
    // Changing to a solo trip cancels the invitations: the ones on their way have to arrive first.
    if (snapshot.tripType === "solo") await invitesSettled();
    const startDate = snapshot.travelDates.departureDate ?? snapshot.travelDates.startDate ?? undefined;
    const endDate = snapshot.travelDates.returnDate ?? snapshot.travelDates.endDate ?? undefined;
    try {
      const tripId = await runWithDraftTrip(snapshot, async (currentTripId) => {
        await patchCreationState(currentTripId, toCreationState(snapshot));
        await updateDraftTrip(currentTripId, {
          name: buildTripName(snapshot, i18n.language, t),
          description: buildTripDescription(snapshot),
          startDate,
          endDate,
          totalBudget: snapshot.budgetMode === "no-limit" ? 0 : snapshot.budgetAmount,
          currency: snapshot.budgetCurrency,
          workspaceMode: snapshot.tripType === "friends" ? "group" : "solo",
        });
        return currentTripId;
      });
      if (!options?.completing) void syncInvites(tripId);
      return tripId;
    } catch (error) {
      if (errorCode(error) === "WORKSPACE_MODE_GROUP_REQUIRED") {
        setState((s) => (s.tripType === "solo" ? { ...s, tripType: "friends" } : s));
        showToast.error(t("tripWorkspace.settings.soloModeMembersBlocked"));
      }
      throw error;
    }
  }, [i18n.language, invitesSettled, isAuthenticated, patchCreationState, runWithDraftTrip, syncInvites, t, updateDraftTrip]);

  useEffect(() => {
    if (!isDraftReady || !isAuthenticated || !shouldPersistOnboarding(state) || isCompletingRef.current) return;
    const serialized = JSON.stringify(state);
    if (serialized === lastSavedStateRef.current) return;

    const timer = window.setTimeout(() => {
      saveQueueRef.current = saveQueueRef.current
        .then(async () => {
          await saveSnapshot(state);
          lastSavedStateRef.current = serialized;
          if (!isCompletingRef.current) keepLocalDraft(latestStateRef.current, draftTripIdRef.current);
        })
        .catch((error) => {
          console.warn("[onboarding] autosave failed", error);
          const isOpen = !isCompletingRef.current && !isFinishedRef.current;
          if (isOpen && isAlreadyCompleted(error) && draftTripIdRef.current) openFinishedTrip(draftTripIdRef.current);
        });
    }, 450);

    return () => window.clearTimeout(timer);
  }, [isAuthenticated, isDraftReady, keepLocalDraft, openFinishedTrip, saveSnapshot, state]);

  const currentStepInfo = STEP_MAP[state.step];

  useEffect(() => {
    setCompletionError(null);
  }, [state.step]);

  useEffect(() => {
    trackAnalytics("onboarding_step_viewed", { step: state.step, step_number: currentStepInfo.num, total_steps: TOTAL_STEPS });
    stepViewedAtRef.current = Date.now();
  }, [currentStepInfo.num, state.step]);

  const alesyaContext = useMemo(() => ({
    step: t(currentStepInfo.labelKey),
    tripType: state.tripType,
    friendsCount: state.selectedFriends.length,
    friendNames: state.selectedFriends.map((f) => f.name),
    budgetMode: state.budgetMode,
    budgetAmount: state.budgetMode === "no-limit" ? undefined : state.budgetAmount,
    budgetCurrency: state.budgetCurrency,
    budgetAmountEur: state.budgetMode === "no-limit" ? undefined : convertToEur(state.budgetAmount, state.budgetCurrency),
    budgetAllocation: state.budgetAllocation,
    departureLocation: state.departureLocation.label,
    departureSource: state.departureLocation.source,
    selectedTripGoal: state.selectedTripGoal,
    selectedTripGoals: state.selectedTripGoals,
    customTripGoal: state.customTripGoal,
    startDate: state.travelDates.startDate ?? state.travelDates.departureDate,
    endDate: state.travelDates.endDate ?? state.travelDates.returnDate,
    nights: Math.max(
      0,
      tripDurationDays(
        (state.travelDates.departureDate ?? state.travelDates.startDate ?? "").slice(0, 10),
        (state.travelDates.returnDate ?? state.travelDates.endDate ?? "").slice(0, 10)
      ) - 1
    ),
    accommodationRequired: true,
    departureDate: state.travelDates.departureDate ?? state.travelDates.startDate,
    returnDate: state.travelDates.returnDate ?? state.travelDates.endDate,
    flexibleDates: state.travelDates.flexibleDates,
    routeStopIds: state.routePlanning.selectedRouteStops.map((s) => s.placeId),
    preferredTransport: state.transport.preferredTransport,
    transportSegments: state.transport.segments,
  }), [currentStepInfo.labelKey, state.tripType, state.selectedFriends, state.budgetMode, state.budgetAmount, state.budgetCurrency, state.budgetAllocation, state.departureLocation, state.selectedTripGoal, state.selectedTripGoals, state.customTripGoal, state.travelDates, state.routePlanning, state.transport, t]);

  const handleSelectTripType = useCallback((type: TripType) => {
    if (!onboardingStartedRef.current) {
      onboardingStartedRef.current = true;
      trackAnalytics("onboarding_started", { entry_point: "dashboard" });
    }
    if (type === "solo") forgetInvites();
    setState((s) => {
      if (type === "solo") {
        return {
          ...s,
          tripType: "solo",
          step: "budget",
          selectedFriends: [],
          emailInvites: [],
        };
      }
      return { ...s, tripType: "friends", step: "inviteFriends" };
    });
  }, [forgetInvites]);

  const handleRemoveFriend = useCallback((id: string) => {
    removeFriends(state.selectedFriends.filter((friend) => friend.id === id));
  }, [removeFriends, state.selectedFriends]);

  const handleClearAll = useCallback(() => {
    removeFriends(state.selectedFriends);
  }, [removeFriends, state.selectedFriends]);

  const handleBudgetModeChange = useCallback((mode: BudgetMode) => {
    setState((s) => ({ ...s, budgetMode: mode }));
  }, []);

  const handleBudgetAmountChange = useCallback((amount: number) => {
    typedBudgetRef.current = null;
    setState((s) => ({ ...s, budgetAmount: amount }));
  }, []);

  const { budgetAmount, budgetCurrency } = state;
  const handleBudgetCurrencyChange = useCallback((currency: BudgetCurrency) => {
    if (currency === budgetCurrency) return;
    const typed = (typedBudgetRef.current ??= { amount: budgetAmount, currency: budgetCurrency });
    const amount = currency === typed.currency ? typed.amount : convertBudgetAmount(typed.amount, typed.currency, currency);
    setState((s) => ({ ...s, budgetCurrency: currency, budgetAmount: amount }));
  }, [budgetAmount, budgetCurrency]);

  const handleBudgetAllocationChange = useCallback((allocation: BudgetAllocation) => {
    setState((s) => ({ ...s, budgetAllocation: allocation }));
  }, []);

  const handleDepartureLocationChange = useCallback((location: DepartureLocation) => {
    setState((s) => ({ ...s, departureLocation: location }));
  }, []);

  const handleTripGoalChange = useCallback((goal: TripGoal) => {
    setState((s) => {
      const selected = s.selectedTripGoals.includes(goal)
        ? (s.selectedTripGoals.length > 1 ? s.selectedTripGoals.filter((item) => item !== goal) : s.selectedTripGoals)
        : [...s.selectedTripGoals, goal];
      return { ...s, selectedTripGoals: selected, selectedTripGoal: selected[0] ?? goal };
    });
  }, []);

  const handleCustomTripGoalChange = useCallback((customTripGoal: string) => {
    setState((s) => ({ ...s, customTripGoal }));
  }, []);

  const handleTravelDatesChange = useCallback((dates: TravelDates) => {
    const startDate = dates.departureDate ?? dates.startDate;
    const endDate = dates.returnDate ?? dates.endDate;
    setAreDatesPassed(false);
    setState((s) => ({
      ...s,
      travelDates: {
        ...dates,
        startDate: startDate ?? null,
        endDate: endDate ?? null,
        departureDate: startDate ?? null,
        returnDate: endDate ?? null,
      },
    }));
  }, []);

  // Two changes of one click must add up, so each one starts from the latest state.
  const handleRoutePlanningChange = useCallback((change: (current: RoutePlanningState) => RoutePlanningState) => {
    setState((s) => ({ ...s, routePlanning: change(s.routePlanning) }));
  }, []);

  const handleTransportChange = useCallback((transport: TransportState) => {
    setState((s) => ({ ...s, transport }));
  }, []);

  const handleBack = useCallback(() => {
    if (state.step === "tripType") {
      router.push("/dashboard/trips");
      return;
    }
    if (state.step === "inviteFriends") {
      setState((s) => ({ ...s, step: "tripType" }));
    } else if (state.step === "budget") {
      if (state.tripType === "friends") {
        setState((s) => ({ ...s, step: "inviteFriends" }));
      } else {
        setState((s) => ({ ...s, step: "tripType" }));
      }
    } else if (state.step === "departure") {
      setState((s) => ({ ...s, step: "budget" }));
    } else if (state.step === "tripGoal") {
      setState((s) => ({ ...s, step: "departure" }));
    } else if (state.step === "dates") {
      setState((s) => ({ ...s, step: "tripGoal" }));
    } else if (state.step === "routePlanning") {
      setState((s) => ({ ...s, step: "dates" }));
    } else if (state.step === "transport") {
      setState((s) => ({ ...s, step: "routePlanning" }));
    } else if (state.step === "placeholder") {
      setState((s) => ({ ...s, step: "transport" }));
    }
  }, [router, state.step, state.tripType]);

  const handleNext = useCallback(() => {
    if (state.step === "placeholder" || (state.step === "dates" && !isTravelDateRangeValid(state.travelDates))) return;
    trackAnalytics("onboarding_step_completed", {
      step: state.step,
      step_number: STEP_MAP[state.step].num,
      total_steps: TOTAL_STEPS,
      duration_seconds: Math.max(0, Math.round((Date.now() - stepViewedAtRef.current) / 1000)),
    });
    if (state.step === "budget") {
      setState((s) => ({ ...s, step: "departure" }));
    } else if (state.step === "inviteFriends") {
      setState((s) => ({ ...s, step: "budget" }));
    } else if (state.step === "departure") {
      setState((s) => ({ ...s, step: "tripGoal" }));
    } else if (state.step === "tripGoal") {
      setState((s) => ({ ...s, step: "dates" }));
    } else if (state.step === "dates") {
      if (!isTravelDateRangeValid(state.travelDates)) return;
      setState((s) => ({ ...s, step: "routePlanning" }));
    } else if (state.step === "routePlanning") {
      setState((s) => ({ ...s, step: "transport" }));
    } else if (state.step === "transport") {
      setState((s) => ({ ...s, step: "placeholder" }));
    }
  }, [state]);

  const handleSaveExit = useCallback(() => {
    saveQueueRef.current = saveQueueRef.current
      .then(async () => {
        await saveSnapshot(state);
      })
      .finally(() => router.push("/dashboard/trips"));
  }, [router, saveSnapshot, state]);

  const handleOpenPlanner = useCallback(async () => {
    if (isOpeningPlanner || isCompletingRef.current) return;
    if (!isTravelDateRangeValid(state.travelDates)) {
      setAreDatesPassed(true);
      setState((s) => ({ ...s, step: "dates" }));
      return;
    }

    const loaderStartedAt = Date.now();
    const waitForLoaderAnimation = async () => {
      const remaining = 4000 - (Date.now() - loaderStartedAt);
      if (remaining > 0) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, remaining));
      }
    };

    isCompletingRef.current = true;
    setIsOpeningPlanner(true);
    setCompletionError(null);

    const snapshot = {
      ...state,
      step: "placeholder" as const,
      routePlanning: {
        ...state.routePlanning,
        servicePlaceIds: [],
        selectedServiceStops: [],
      },
    };

    // Do not chain onto autosave queue — a hung POST /trips would block completion forever.
    saveQueueRef.current = Promise.resolve();

    try {
      const tripId = await saveSnapshot(snapshot, { completing: true });
      if (!tripId) {
        setCompletionError(t("onboarding.summaryCompleteNoTrip"));
        return;
      }
      lastSavedStateRef.current = JSON.stringify(snapshot);

      if (snapshot.routePlanning.selectedRouteStops.length === 0) {
        // An unsuccessful attempt may have saved places that were taken out of the route since.
        await saveWizardPlaces(tripId, []);
      }
      const route = await saveOnboardingRoute(tripId, toCreationState(snapshot), i18n.language);
      if (route?.maxPoints) {
        showToast.error(t("tripWorkspace.locations.freeRoutePointLimit", { max: route.maxPoints }));
      }
      if (snapshot.budgetMode === "use-budget" && snapshot.budgetAmount > 0) {
        await saveTripBudget(tripId, {
          total_budget: snapshot.budgetAmount,
          currency: snapshot.budgetCurrency,
          categories: categoryLimitsFromAllocation(
            snapshot.budgetAmount,
            snapshot.budgetAllocation
          ),
        }).catch((error) => {
          console.warn("[onboarding] budget seed failed", error);
        });
      }
      // The last step: until everything is saved the trip stays a draft and the button can be pressed again.
      await patchCreationState(tripId, { onboardingCompleted: true });
      isFinishedRef.current = true;
      clearOnboardingDraft();

      const { setActiveTrip, syncTrip, setRoute, setRoutePoints } = useTripsStore.getState();
      if (route?.routePoints.length) {
        const start = (snapshot.travelDates.departureDate ?? snapshot.travelDates.startDate)?.slice(0, 10) ?? "";
        const end = (snapshot.travelDates.returnDate ?? snapshot.travelDates.endDate)?.slice(0, 10) ?? "";
        setRoutePoints(tripId, route.routePoints);
        setRoute(tripId, {
          destination: buildTripName(snapshot, i18n.language, t),
          description: buildTripDescription(snapshot),
          totalDuration: t("common.dayCount", { count: tripDurationDays(start, end) }),
          points: route.routePoints.map((point) => ({
            name: point.name,
            description: point.description,
            coordinates: point.coordinates,
            category: "sight",
            estimatedTime: point.estimatedTime,
          })),
        });
      }
      setActiveTrip(tripId);
      await syncTrip(tripId);
      void syncInvites(tripId);

      trackAnalytics("onboarding_completed", {
        route_stop_count: snapshot.routePlanning.selectedRouteStops.length,
        trip_type: snapshot.tripType ?? "solo",
      });
      trackAnalytics("trip_created", { source: "onboarding" });
      await waitForLoaderAnimation();
      router.push(`/dashboard/trip/${tripId}`);
    } catch (error) {
      console.warn("[onboarding] complete onboarding failed", error);
      const maxPoints = routePointLimitFromError(error);
      if (isAlreadyCompleted(error) && draftTripIdRef.current) {
        openFinishedTrip(draftTripIdRef.current);
      } else if (maxPoints !== null) {
        setCompletionError(t("tripWorkspace.locations.freeRoutePointLimit", { max: maxPoints }));
      } else if (errorCode(error) === "WORKSPACE_MODE_GROUP_REQUIRED") {
        setCompletionError(t("tripWorkspace.settings.soloModeMembersBlocked"));
      } else if (errorCode(error) === "TRIP_TOO_LONG") {
        setCompletionError(t("tripWorkspace.settings.tripTooLong"));
      } else if (errorCode(error) === "TRIP_DATES_CALENDAR_CONFLICT") {
        setCompletionError(t("tripWorkspace.settings.calendarDateConflict"));
      } else {
        setCompletionError(t("onboarding.summaryCompleteFailed"));
      }
    } finally {
      await waitForLoaderAnimation();
      isCompletingRef.current = false;
      setIsOpeningPlanner(false);
    }
  }, [
    isOpeningPlanner,
    i18n.language,
    openFinishedTrip,
    patchCreationState,
    router,
    saveSnapshot,
    state,
    syncInvites,
    t,
  ]);

  const handleSkip = useCallback(() => {
    if (state.step === "inviteFriends") {
      setState((s) => ({ ...s, step: "budget" }));
    } else if (state.step === "budget") {
      setState((s) => ({ ...s, budgetMode: "no-limit", step: "departure" }));
    } else if (state.step === "routePlanning") {
      const nextState: OnboardingState = {
        ...state,
        step: "transport",
        routePlanning: { ...DEFAULT_ROUTE_PLANNING },
      };
      setState(nextState);
      saveQueueRef.current = saveQueueRef.current
        .then(async () => {
          const tripId = await saveSnapshot(nextState);
          if (!tripId) return;
          await saveWizardPlaces(tripId, []);
          const { setRoute, setRoutePoints } = useTripsStore.getState();
          setRoute(tripId, null);
          setRoutePoints(tripId, []);
        })
        .catch((error) => {
          console.warn("[onboarding] create route later save failed", error);
        });
    }
    }, [saveSnapshot, state]);

  const isStep1 = state.step === "tripType";
  const isPlaceholder = state.step === "placeholder";
  const isDeparture = state.step === "departure";
  const isDates = state.step === "dates";
  const isRoutePlanning = state.step === "routePlanning";
  const isTransport = state.step === "transport";
  const datesNextDisabled = isDates && !isTravelDateRangeValid(state.travelDates);

  // Step 1 must not be offered while an earlier draft may still arrive.
  if (!isDraftReady) return <Loader fullPage />;

  return (
    <OnboardingLayout
      currentStep={currentStepInfo.num}
      totalSteps={TOTAL_STEPS}
      stepLabel={t(currentStepInfo.labelKey)}
      onBack={handleBack}
      onNext={handleNext}
      onSaveExit={handleSaveExit}
      nextDisabled={datesNextDisabled}
      hideNext={isStep1 || isPlaceholder}
      showSkip={state.step === "inviteFriends" || state.step === "budget" || isRoutePlanning}
      onSkip={handleSkip}
      skipLabel={isRoutePlanning ? t("onboarding.createLater") : state.step === "budget" ? t("onboarding.skipStep") : undefined}
      nextLabel={
        state.step === "inviteFriends" || state.step === "departure" || state.step === "tripGoal" || isDates || isRoutePlanning
          ? t("onboarding.continue")
          : isTransport
          ? t("onboarding.transportNextStep")
          : undefined
      }
      alesyaContext={alesyaContext}
      wide={isDeparture || isDates || isTransport}
      fullscreen={isRoutePlanning}
      scrollFromTop={isTransport}
      hideAlesyaFab={isRoutePlanning}
    >
      {isStep1 && (
        <TripTypeStep
          tripType={state.tripType}
          onSelectTripType={handleSelectTripType}
        />
      )}

      {state.step === "inviteFriends" && (
        <InviteFriendsStep
          selectedFriends={state.selectedFriends}
          emailInvites={state.emailInvites}
          onAddFriend={invites.addFriend}
          onAddEmailInvite={invites.addEmailInvite}
          onRemoveFriend={handleRemoveFriend}
          onClearAll={handleClearAll}
          onCreateInviteLink={invites.createInviteLink}
          failedInvites={invites.failedInvites}
          freePlaces={invites.freePlaces}
        />
      )}

      {state.step === "budget" && (
        <BudgetStep
          budgetMode={state.budgetMode}
          budgetAmount={state.budgetAmount}
          budgetCurrency={state.budgetCurrency}
          budgetAllocation={state.budgetAllocation}
          onBudgetModeChange={handleBudgetModeChange}
          onBudgetAmountChange={handleBudgetAmountChange}
          onBudgetCurrencyChange={handleBudgetCurrencyChange}
          onBudgetAllocationChange={handleBudgetAllocationChange}
        />
      )}

      {isDeparture && (
        <DepartureStep
          departureLocation={state.departureLocation}
          onDepartureLocationChange={handleDepartureLocationChange}
        />
      )}

      {state.step === "tripGoal" && (
        <TripGoalStep
          selectedTripGoals={state.selectedTripGoals}
          customTripGoal={state.customTripGoal}
          onSelectTripGoal={handleTripGoalChange}
          onCustomTripGoalChange={handleCustomTripGoalChange}
        />
      )}

      {isDates && (
        <DatesStep
          travelDates={state.travelDates}
          onTravelDatesChange={handleTravelDatesChange}
          notice={areDatesPassed ? t("onboarding.datesPassed") : undefined}
        />
      )}

      {isRoutePlanning && (
        <RoutePlanningStep
          departureLocation={state.departureLocation}
          selectedTripGoal={state.selectedTripGoal}
          selectedTripGoals={state.selectedTripGoals}
          customTripGoal={state.customTripGoal}
          paidAlesyaEnabled={canAccessAlesya}
          subscriptionResolved={subscriptionResolved}
          maxRoutePoints={maxRoutePoints}
          travelDates={state.travelDates}
          budgetMode={state.budgetMode}
          budgetAmount={state.budgetAmount}
          budgetCurrency={state.budgetCurrency}
          budgetAllocation={state.budgetAllocation}
          routePlanning={state.routePlanning}
          onRoutePlanningChange={handleRoutePlanningChange}
        />
      )}

      {isTransport && (
        <TransportStep
          transport={state.transport}
          departureLocation={state.departureLocation}
          routeStops={state.routePlanning.selectedRouteStops}
          travelDates={state.travelDates}
          onTransportChange={handleTransportChange}
        />
      )}

      {isPlaceholder && (
        <TripSummaryStep
          state={state}
          onOpenPlanner={handleOpenPlanner}
          isOpeningPlanner={isOpeningPlanner}
          completionError={completionError}
        />
      )}
    </OnboardingLayout>
  );
}
