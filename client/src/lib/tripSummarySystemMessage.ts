import { format } from "date-fns";
import { be, enUS, ru, zhCN } from "date-fns/locale";
import type { TFunction } from "i18next";
import { numberLocale } from "@/i18n/locales";
import { catalogCleanName } from "@/lib/catalogLocations";
import { datePattern, normalizeAppLocale } from "@/lib/dateUtils";
import { departureLabel } from "@/lib/departureLabel";
import { placeName } from "@/lib/placeDirectory";
import { knownTripStops, tripBudget, tripGoals, wizardAnswers, type NamedStop, type TripBudget } from "@/lib/tripPlan";
import type { GroupMessage, Trip } from "@/store/tripsStore";

export const TRIP_SUMMARY_MARKER = "__trip_summary__";

const LEGACY_TRIP_CREATED_TEXTS = new Set([
  "Поездка создана",
  TRIP_SUMMARY_MARKER,
]);

const MAX_SHOWN_STOPS = 4;

const DATE_FNS_LOCALES = { ru, en: enUS, be, zh: zhCN } as const;

/** Relative keys under tripWorkspace.chat.tripSummary — pass t from useTranslation keyPrefix. */
export type TripSummaryT = TFunction;

export interface TripSummaryRow {
  id: string;
  label: string;
  value: string;
  hint?: string;
}

export interface TripSummaryAlesyaItem {
  id: string;
  label: string;
  prompt: string;
}

export interface TripSummaryCardModel {
  tripName: string;
  title: string;
  subtitle: string;
  rows: TripSummaryRow[];
  alesyaTitle: string;
  alesyaHint: string;
  alesyaItems: TripSummaryAlesyaItem[];
}

/** What the server says now. A part that is not loaded yet comes from the trip itself. */
export interface CurrentTripPlan {
  stops?: NamedStop[];
  budget?: TripBudget | null;
}

/** The places whose names the card shows; the other stops are only counted. */
export function shownStopIds(stops: NamedStop[]): string[] {
  return [...new Set(stops.flatMap((stop) => (stop.id ? [stop.id] : [])))].slice(0, MAX_SHOWN_STOPS);
}

/** One name per place: a place that is visited twice is still one place. */
function routeStopNames(trip: Trip, stops: NamedStop[], language: string): string[] {
  const names = new Map<string, string>();
  for (const { id, name } of stops) {
    const saved = name?.trim();
    const label = id ? placeName(id, language, saved) : catalogCleanName(saved);
    if (label && !names.has(id || label)) names.set(id || label, label);
  }

  const destination = trip.route?.destination?.trim();
  return names.size === 0 && destination ? [destination] : [...names.values()];
}

function resolveTravelDate(value: string | null | undefined): Date | null {
  if (!value?.trim()) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) {
    const parsed = new Date(`${value.slice(0, 10)}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const autoMatch = value.match(/^auto\s+\+(\d+)\s+days?$/i);
  if (autoMatch) {
    const parsed = new Date();
    parsed.setHours(0, 0, 0, 0);
    parsed.setDate(parsed.getDate() + Number(autoMatch[1]));
    return parsed;
  }
  return null;
}

function formatTravelDates(
  trip: Trip,
  t: TripSummaryT,
  language: string
): { value: string; hint?: string } {
  const cs = trip.creationState?.travelDates;
  const locale = DATE_FNS_LOCALES[normalizeAppLocale(language)];

  const start =
    resolveTravelDate(trip.startDate) ??
    resolveTravelDate(cs?.departureDate ?? null);
  const end =
    resolveTravelDate(trip.endDate) ??
    resolveTravelDate(cs?.returnDate ?? null);

  if (!start && !end) {
    return { value: t("notSpecified") };
  }

  const fmt = (date: Date) => format(date, datePattern("d MMM yyyy", language), { locale });
  const value =
    start && end
      ? `${fmt(start)} — ${fmt(end)}`
      : start
        ? t("fromDate", { date: fmt(start) })
        : t("untilDate", { date: fmt(end!) });

  if (cs?.flexibleDates) {
    return {
      value,
      hint: t("flexibleDates"),
    };
  }

  if (start && end) {
    const nights = Math.max(
      0,
      Math.round((end.getTime() - start.getTime()) / 86400000)
    );
    if (nights >= 0) {
      return {
        value,
        hint: t("duration", {
          days: nights + 1,
          nights,
        }),
      };
    }
  }

  return { value };
}

function formatDeparture(trip: Trip, t: TripSummaryT, tRoot: TFunction): string {
  const departure = wizardAnswers(trip)?.departureLocation;
  if (!departure?.label?.trim() && !departure?.city?.trim()) {
    return t("notSpecified");
  }

  const isGeo =
    departure.source === "browser-geolocation" ||
    departure.source === "geocode";

  if (isGeo) {
    const city = departure.city?.trim() || departure.label.split(",")[0]?.trim();
    const myLocation = tRoot("tripWorkspace.route.myLocation", "MY LOCATION");
    return city ? `${myLocation} · ${city}` : myLocation;
  }

  return departureLabel(departure, tRoot) || departure.city?.trim() || t("notSpecified");
}

function formatTransport(trip: Trip, t: TripSummaryT): string {
  const mode = wizardAnswers(trip)?.transport?.preferredTransport?.trim();
  if (!mode) return t("notSpecified");
  return t(`transportModes.${mode}`, mode);
}

function formatGoal(trip: Trip, tRoot: TFunction): string {
  const goals = tripGoals(trip)
    .map((goal) => tRoot(`onboarding.tripGoal${goal.charAt(0).toUpperCase() + goal.slice(1)}`, goal))
    .join(", ");
  const customGoal = wizardAnswers(trip)?.customTripGoal?.trim();
  return [goals, customGoal].filter(Boolean).join(": ")
    || tRoot("tripWorkspace.chat.tripSummary.notSpecified", "Not set yet");
}

function formatBudget(budget: TripBudget | null, t: TripSummaryT, language: string): string | null {
  if (!budget?.amount) return null;
  return t("budgetValue", { amount: budget.amount.toLocaleString(numberLocale(language)), currency: budget.currency });
}

function formatRouteStops(stops: string[], t: TripSummaryT): string {
  if (stops.length === 0) {
    return t("routeEmpty");
  }
  if (stops.length <= MAX_SHOWN_STOPS) return stops.join(" → ");
  const head = stops.slice(0, 3).join(" → ");
  return t("routeMore", {
    route: head,
    count: stops.length - 3,
  });
}

function readAlesyaItems(t: TripSummaryT): TripSummaryAlesyaItem[] {
  const raw = t("alesyaItems", { returnObjects: true, defaultValue: [] });
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, index) => {
      if (!item || typeof item !== "object") return null;
      const row = item as { label?: string; prompt?: string };
      if (!row.label?.trim() || !row.prompt?.trim()) return null;
      return {
        id: `alesya-${index}`,
        label: row.label.trim(),
        prompt: row.prompt.trim(),
      };
    })
    .filter(Boolean) as TripSummaryAlesyaItem[];
}

export function buildTripSummaryCardModel(
  trip: Trip,
  t: TripSummaryT,
  tRoot: TFunction,
  language: string,
  current: CurrentTripPlan = {}
): TripSummaryCardModel {
  const stops = routeStopNames(trip, current.stops ?? knownTripStops(trip), language);
  const dates = formatTravelDates(trip, t, language);
  const budget = formatBudget(current.budget === undefined ? tripBudget(trip) : current.budget, t, language);

  const rows: TripSummaryRow[] = [
    {
      id: "departure",
      label: t("departure"),
      value: formatDeparture(trip, t, tRoot),
    },
    {
      id: "route",
      label: t("route"),
      value: formatRouteStops(stops, t),
    },
    {
      id: "dates",
      label: t("dates"),
      value: dates.value,
      hint: dates.hint,
    },
    {
      id: "transport",
      label: t("transport"),
      value: formatTransport(trip, t),
    },
    {
      id: "goal",
      label: t("goal"),
      value: formatGoal(trip, tRoot),
    },
  ];

  if (budget) {
    rows.push({
      id: "budget",
      label: t("budget"),
      value: budget,
    });
  }

  return {
    tripName: trip.name,
    title: t("title"),
    subtitle: t("subtitle", { name: trip.name }),
    rows,
    alesyaTitle: t("alesyaTitle"),
    alesyaHint: t(
      "alesyaHint"
    ),
    alesyaItems: readAlesyaItems(t),
  };
}

export function isTripSummarySystemMessage(message: GroupMessage): boolean {
  if (message.type !== "system" || message.deleted) return false;
  if (message.attachments?.some((a) => a.type === "trip-summary")) return true;
  if (LEGACY_TRIP_CREATED_TEXTS.has(message.text.trim())) return true;
  if (/^trip created/i.test(message.text.trim())) return true;
  return false;
}

/** Text of a notice about a member in the language of the page: the server stores it in Russian. */
export function systemNoticeText(message: GroupMessage, t: TFunction): string {
  const event = message.attachments?.find((attachment) => attachment.type === "system-event");
  if (event?.type !== "system-event") return message.text;
  return event.event === "member-left"
    ? t("groupChatExtra.memberLeftSystem", { name: event.actorName })
    : t("groupChatExtra.memberRemovedSystem", { name: event.actorName });
}

export function buildGuestTripSummaryMessage(tripId: string): GroupMessage {
  return {
    id: `${tripId}-trip-summary`,
    userId: "system",
    userName: "System",
    text: TRIP_SUMMARY_MARKER,
    timestamp: new Date().toISOString(),
    type: "system",
    attachments: [{ type: "trip-summary" }],
  };
}
