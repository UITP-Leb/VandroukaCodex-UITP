/** Kinds of calendar events the API accepts. `calendar_events_type_check` in the database lists the same values. */
export const CALENDAR_EVENT_TYPES = [
  "flight",
  "hotel",
  "activity",
  "walk",
  "route-stop",
  "restaurant",
  "fuel",
  "transport",
] as const;
