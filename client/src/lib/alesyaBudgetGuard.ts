import type { Trip } from "@/store/tripsStore";
import { convertCurrency } from "@/lib/currencyRates";
import { tripBudget, wizardAnswers, type TripBudget } from "@/lib/tripPlan";
import { tripDurationDaysFromTrip } from "@/lib/tripTravelDates";

export const ALESYA_BUDGET_MIN_BYN = 0;
export const ALESYA_BUDGET_MAX_BYN = 1_000_000;

export type AlesyaBudgetBreakdown = {
  currency: "BYN";
  /** `null` when the trip has no limit: that is not a budget of zero. */
  totalBudgetByn: number | null;
  travelerCount: number;
  days: number;
  nights: number;
  transportByn: number;
  accommodationByn: number;
  foodByn: number;
  activitiesByn: number;
  reserveByn: number;
  totalEstimateByn: number;
  overBudgetByn: number;
  warnings: string[];
  allowedTransport: Array<"walk" | "public" | "train" | "bus" | "car">;
};

function travelerCount(trip: Trip): number {
  const joined = Math.max(trip.members?.length ?? 0, trip.participantIds?.length ?? 0, 1);
  // Until the others join, a group trip is estimated for the number of people it is planned for.
  return joined > 1 || trip.workspaceMode !== "group" ? joined : Math.max(joined, trip.creationState?.travelers ?? 1);
}

function stopCount(trip: Trip): number {
  return Math.max(
    trip.route?.points?.length ?? 0,
    trip.routePoints?.length ?? 0,
    trip.creationState?.routePlanning?.selectedRouteStops?.length ?? 0,
    1
  );
}

function budgetByn(trip: Trip): number | null {
  const budget = tripBudget(trip);
  if (!budget) return null;
  const converted = convertCurrency(budget.amount, budget.currency, "BYN");
  if (!Number.isFinite(converted)) return 0;
  return Math.min(ALESYA_BUDGET_MAX_BYN, Math.max(ALESYA_BUDGET_MIN_BYN, Math.round(converted)));
}

export function estimateAlesyaTripBudget(trip: Trip): AlesyaBudgetBreakdown {
  const totalBudgetByn = budgetByn(trip);
  const people = travelerCount(trip);
  const days = Math.max(1, tripDurationDaysFromTrip(trip));
  const nights = Math.max(0, days - 1);
  const points = stopCount(trip);
  const preferredTransport = (wizardAnswers(trip)?.transport?.preferredTransport ?? "").toLowerCase();

  const walkingOnly = totalBudgetByn === 0;
  const transportByn = walkingOnly
    ? 0
    : preferredTransport === "car"
      ? Math.max(40, points * 22)
      : preferredTransport === "train" || preferredTransport === "bus"
        ? Math.max(18, points * 12) * people
        : Math.max(20, points * 10) * people;
  const accommodationByn = walkingOnly ? 0 : nights * people * 70;
  const foodByn = walkingOnly ? 0 : days * people * 28;
  const activitiesByn = walkingOnly
    ? 0
    : (trip.route?.points ?? []).reduce((sum, point) => sum + Number(point.estimatedCost ?? 0), 0);
  const reserveByn = walkingOnly ? 0 : Math.round((transportByn + accommodationByn + foodByn + activitiesByn) * 0.1);
  const totalEstimateByn = Math.round(transportByn + accommodationByn + foodByn + activitiesByn + reserveByn);
  const overBudgetByn = totalBudgetByn === null ? 0 : Math.max(0, totalEstimateByn - totalBudgetByn);

  const allowedTransport: AlesyaBudgetBreakdown["allowedTransport"] =
    totalBudgetByn === 0
      ? ["walk"]
      : totalBudgetByn !== null && totalBudgetByn < transportByn && preferredTransport === "car"
        ? ["walk", "public", "train", "bus"]
        : ["walk", "public", "train", "bus", "car"];

  const warnings: string[] = [];
  if (totalBudgetByn === 0) {
    warnings.push("Бюджет 0 BYN: только бесплатные прогулки, бесплатные места и без платного транспорта/отелей.");
  } else if (overBudgetByn > 0) {
    warnings.push(`Оценка выше бюджета примерно на ${overBudgetByn} BYN.`);
  }
  if (preferredTransport === "car" && !allowedTransport.includes("car")) {
    warnings.push("На топливо бюджета не хватает: лучше поезд/автобус или маршрут короче.");
  }
  if (nights > 0 && totalBudgetByn && accommodationByn > totalBudgetByn * 0.45) {
    warnings.push("Проживание съедает большую часть бюджета: лучше хостел/агроусадьба/меньше ночей.");
  }

  return {
    currency: "BYN",
    totalBudgetByn,
    travelerCount: people,
    days,
    nights,
    transportByn: Math.round(transportByn),
    accommodationByn: Math.round(accommodationByn),
    foodByn: Math.round(foodByn),
    activitiesByn: Math.round(activitiesByn),
    reserveByn,
    totalEstimateByn,
    overBudgetByn,
    warnings,
    allowedTransport,
  };
}

/** Currencies the way people write them. "Roubles" alone may be Belarusian or Russian. */
const CURRENCY_NAMES: Array<[RegExp, string[]]> = [
  [/^(?:byn|br|бел|白)/iu, ["BYN"]],
  [/^(?:usd|\$|долл|долар|бакс|dollar|美)/iu, ["USD"]],
  [/^(?:eur|€|евро|еўра|欧)/iu, ["EUR"]],
  [/^(?:rub(?!l)|₽|рос|рас|俄)/iu, ["RUB"]],
  [/^(?:руб|roubl|rubl|卢布)/iu, ["BYN", "RUB"]],
  // No trip is kept in these.
  [/^(?:pln|zł|злот|cny|¥|юан|元|gbp|£|фунт|pound)/iu, []],
];

/** True when the message asks for the budget the trip has already, in the same currency. */
export function asksForCurrentBudget(message: string, budget: TripBudget): boolean {
  const match = message.match(/(?:бюдж[еэ]т|budget|预算)[^0-9]{0,24}([0-9][0-9\s.,]*)/iu);
  if (!match) return false;
  const amount = Number(match[1].replace(/\s+/g, "").replace(",", ".").replace(/\.$/, ""));
  if (!Number.isFinite(amount) || Math.abs(amount - budget.amount) >= 0.01) return false;

  const after = message.slice(match.index! + match[0].length);
  const sign = match[0].slice(0, -match[1].length).trimEnd().slice(-1);
  const named = CURRENCY_NAMES.find(([name]) => name.test(after) || name.test(sign));
  return !named || named[1].includes(budget.currency);
}

export function buildAlesyaBudgetPromptBlock(trip: Trip): string {
  const b = estimateAlesyaTripBudget(trip);
  const alloc = b.totalBudgetByn === null ? undefined : trip.creationState?.budgetAllocation;
  const lines = [
    "Budget guard:",
    b.totalBudgetByn === null
      ? "- Total user budget: no limit is set."
      : `- Total user budget: ${b.totalBudgetByn} BYN (hard context, max UI cap ${ALESYA_BUDGET_MAX_BYN} BYN).`,
    `- Travelers/days/nights: ${b.travelerCount}/${b.days}/${b.nights}.`,
    `- Estimate: transport ${b.transportByn}, accommodation ${b.accommodationByn}, food ${b.foodByn}, activities ${b.activitiesByn}, reserve ${b.reserveByn}, total ${b.totalEstimateByn} BYN.`,
    `- Allowed transport: ${b.allowedTransport.join(", ")}.`,
    b.warnings.length ? `- Warnings: ${b.warnings.join(" ")}` : "- Warnings: none.",
    "- If over budget, warn and offer cheaper alternatives; do not silently ignore budget.",
  ];
  if (alloc) {
    lines.push(
      `- User's allocation preference (source of truth for distribution): transport ${alloc.transport}%, accommodation ${alloc.stay}%, food ${alloc.food}%, activities ${alloc.fun}%. Respect these ratios when suggesting cost distribution.`
    );
  }
  return lines.join("\n");
}
