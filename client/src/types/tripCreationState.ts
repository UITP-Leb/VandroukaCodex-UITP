import { toDateInputValue } from "@/lib/dateUtils";

export interface TripBudgetAllocation {
  transport: number;
  stay: number;
  food: number;
  fun: number;
}

export interface TripDepartureLocation {
  label: string;
  city: string;
  country: string;
  source: string;
  lat?: number;
  lng?: number;
}

export interface TripTravelDates {
  startDate?: string | null;
  endDate?: string | null;
  departureDate: string | null;
  returnDate: string | null;
  flexibleDates: boolean;
}

export interface TripRoutePlanning {
  routeInitialized?: boolean;
  selectedRouteStops: unknown[];
  servicePlaceIds?: string[];
  selectedServiceStops?: Array<{
    id: string;
    anchorId: string;
    kind: "lodging" | "food";
    name: string;
    description: string;
    coordinates: [number, number];
    city?: string;
    region?: string;
    priceLabel?: string;
  }>;
  recommendedPlaceIds: string[];
  /** Catalog places the user explicitly removed from the translucent nearby suggestions for this trip. */
  dismissedSuggestedPlaceIds?: string[];
  /** Event IDs removed from route corridor recommendations, persisted per trip. */
  dismissedSuggestedEventIds?: string[];
  routeBasis?: string;
  routeEdited?: boolean;
  selectedPlaceModalId: string | null;
  lastAlesyaQuery: string;
}

export interface TripTransportPlanning {
  preferredTransport: string;
  segments: unknown[];
}

export interface TripCreationState {
  /** Set true when user finishes the onboarding wizard (opens trip planner). */
  onboardingCompleted?: boolean;
  step: string;
  tripType: string | null;
  /** How many people the trip is planned for, when it was stated before anybody joined. */
  travelers?: number;
  selectedFriends: unknown[];
  emailInvites: unknown[];
  budgetMode: string;
  budgetAmount: number;
  budgetCurrency: "BYN" | "RUB" | "USD" | "EUR";
  budgetAllocation: TripBudgetAllocation;
  departureLocation: TripDepartureLocation;
  selectedTripGoal: string;
  selectedTripGoals?: string[];
  customTripGoal: string;
  travelDates: TripTravelDates;
  routePlanning: TripRoutePlanning;
  transport: TripTransportPlanning;
}

/** Real dates, not "in a week": a new trip must not move to the next day every day. */
function dateInDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return toDateInputValue(date);
}

export const DEFAULT_TRIP_CREATION_STATE: TripCreationState = {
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
    startDate: dateInDays(7),
    endDate: dateInDays(14),
    departureDate: dateInDays(7),
    returnDate: dateInDays(14),
    flexibleDates: false,
  },
  routePlanning: {
    routeInitialized: false,
    selectedRouteStops: [],
    servicePlaceIds: [],
    selectedServiceStops: [],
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
};
