export type StoredTripFields = {
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  total_budget: string | number;
  currency: string;
  workspace_mode: string;
};

export type TripChange = {
  name?: string;
  startDate?: string | null;
  endDate?: string | null;
  totalBudget?: number;
  currency?: string;
  workspaceMode?: string;
};

/** A request may name fields that keep their value. Only a real change goes on, so that saving a name does not re-check the dates. */
export function changedTripFields(form: TripChange, stored: StoredTripFields): TripChange {
  const before: Required<TripChange> = {
    name: stored.name,
    startDate: stored.start_date,
    endDate: stored.end_date,
    totalBudget: Number(stored.total_budget),
    currency: stored.currency,
    workspaceMode: stored.workspace_mode,
  };
  const changes = Object.entries(form).filter(([key, value]) => value !== undefined && value !== before[key as keyof TripChange]);
  // With another currency the server converts the plan; an amount left as it was is not a new plan.
  return Object.fromEntries(changes);
}

const REFUSALS: Record<string, string> = {
  TRIP_NOT_FOUND: "Поездка не найдена",
  TRIP_DATE_INVALID: "Укажите обе даты поездки. Дата окончания не может быть раньше даты начала.",
  TRIP_TOO_LONG: "Поездка не может длиться больше года.",
  TRIP_DATES_ROUTE_CONFLICT: "В маршруте есть остановки за пределами новых дат. Сначала их нужно перенести на другие дни.",
  TRIP_DATES_CALENDAR_CONFLICT: "В календаре поездки есть события за пределами новых дат. Сначала их нужно перенести.",
  WORKSPACE_MODE_GROUP_REQUIRED: "В поездке несколько участников. Личной она может стать, только когда останется один.",
  BUDGET_CAP_EXCEEDED: "Бюджет больше предельного: не выше 1 000 000 BYN или той же суммы в другой валюте.",
};

export function tripRefusalText(code: string | undefined): string {
  return (code && REFUSALS[code]) || "Не удалось изменить поездку";
}
