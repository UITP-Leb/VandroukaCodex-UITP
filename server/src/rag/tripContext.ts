import { query } from "../db.js";
import { geocodeReverse } from "../lib/geocoder.js";
import { getTripAccess } from "../trips/access.js";
import { loadBudgetForRole } from "../trips/sectionLoaders.js";
import { estimateLocalTransportBetweenCoordinates, type RouteTransportMode } from "../trips/transportEstimator.js";

export interface AlesyaCurrentLocation {
  lat: number;
  lng: number;
}

export interface AlesyaTripContextSnapshot {
  context: string;
  currentCity: string | null;
  /** What this person sees on the budget page; null without a limit. */
  budget: { amount: number; currency: string } | null;
  /** Server-side route_stops, not AI/RAG guesses or browser-supplied places. */
  routeStops: Array<{ id: string; name: string; day: number; time: string | null }>;
  routeStopsComplete: boolean;
}

/** Older routes also hold placeholders for a free day or a place to choose, which no page shows as stops. */
const REAL_STOP = "rs.stop_type <> 'free-day' AND rs.requires_user_choice = false";

interface TripContextOptions {
  currentUserId: string;
  currentLocation?: AlesyaCurrentLocation;
}

/** The name of the city is worth a short wait, not the whole answer about the trip. */
const CITY_WAIT_MS = 1_500;

/** A route up to this long is described in full, a longer one by the day, time and name of every stop. */
const DETAILED_STOPS = 30;
const MAX_ROWS = 200;
/** Characters. A prompt that is too long as a whole is refused, and then there is no answer at all. */
const MAX_DETAILS_LENGTH = 20_000;
const MAX_LIST_LENGTH = 10_000;

/** The rows that fit. The model takes a list for complete unless it is told otherwise. */
function listRows(rows: string[], total: number, what: string): string {
  let length = 0;
  const shown = rows.filter((row) => (length += row.length + 2) <= MAX_LIST_LENGTH);
  const missing = total - shown.length;
  if (missing <= 0) return shown.join("; ");
  return [...shown, `ещё ${what} не показано: ${missing}. Список неполный, не делай выводов о том, чего в нём нет`].join("; ");
}

function cityFromAddress(address?: Record<string, string>): string | null {
  if (!address) return null;
  return address.city ?? address.town ?? address.village ?? address.municipality ?? address.hamlet ?? null;
}

async function resolveCurrentCity(location?: AlesyaCurrentLocation): Promise<string | null> {
  if (!location || !Number.isFinite(location.lat) || !Number.isFinite(location.lng)) return null;
  // A late answer still reaches the cache of the geocoder and serves the next question.
  const city = geocodeReverse(location.lat, location.lng).then(
    ({ ok, hit }) => (ok && hit ? cityFromAddress(hit.address) : null),
    () => null
  );
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(resolve, CITY_WAIT_MS, null); });
  return Promise.race([city, late]).finally(() => clearTimeout(timer));
}

const DEFAULT_GOAL = "culture";

/** A group made without the wizard keeps the defaults of its form: nobody chose them. */
function hasWizardAnswers(state: Record<string, unknown>): boolean {
  const departure = state.departureLocation as { source?: unknown } | undefined;
  const goals = Array.isArray(state.selectedTripGoals) ? state.selectedTripGoals : [];
  const planning = state.routePlanning as
    | { routeInitialized?: unknown; routeBasis?: unknown; selectedRouteStops?: unknown[] }
    | undefined;
  return departure?.source !== "default"
    || planning?.routeInitialized === true
    || planning?.routeBasis !== undefined
    || Boolean(planning?.selectedRouteStops?.length)
    || goals.length > 1
    || (state.selectedTripGoal || DEFAULT_GOAL) !== DEFAULT_GOAL
    || Boolean(state.customTripGoal);
}

/** The same amounts as on the budget page. Without them the rest of the trip is still worth an answer. */
async function loadBudget(tripId: string, userId: string) {
  try {
    const access = await getTripAccess(tripId, userId);
    return access && await loadBudgetForRole(tripId, userId, access.trip, access.role);
  } catch (error) {
    console.error("[rag] the budget of the trip could not be read:", error);
    return null;
  }
}

function routeModeForEstimate(value: string): RouteTransportMode {
  return value === "bus" || value === "train" || value === "flight" || value === "walk" || value === "transit"
    ? value
    : "drive";
}

function conciseDuration(minutes: number): string {
  const total = Math.max(1, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours > 0 && rest > 0) return `${hours} ч ${rest} мин`;
  if (hours > 0) return `${hours} ч`;
  return `${rest} мин`;
}

export async function fetchTripContext(tripId: string, options: TripContextOptions): Promise<string | null> {
  return (await buildTripContext(tripId, options))?.context ?? null;
}

async function buildTripContext(
  tripId: string,
  options: TripContextOptions
): Promise<Pick<AlesyaTripContextSnapshot, "context" | "currentCity" | "budget"> | null> {
  const cityLookup = resolveCurrentCity(options.currentLocation);
  const trip = await query<{
    name: string;
    description: string;
    note: string;
    start_date: string | null;
    end_date: string | null;
    destination: string | null;
    creation_state_json: Record<string, unknown> | null;
  }>(
    `SELECT name, description, note,
            start_date::text, end_date::text, route_json->>'destination' AS destination,
            creation_state_json
     FROM trips WHERE id = $1`,
    [tripId]
  );

  if (!trip[0]) return null;

  const t = trip[0];
  const cs = t.creation_state_json || {};
  const answers = hasWizardAnswers(cs) ? cs : {};
  const parts: string[] = [`Поездка «${t.name}»`];
  if (options.currentUserId) {
    const currentMember = await query<{ user_id: string; name: string; role: string; membership_id: string }>(
      `SELECT tm.user_id::text, COALESCE(u.name, '') AS name, tm.role, tm.membership_id
       FROM trip_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE tm.trip_id = $1 AND tm.user_id::text = $2
       LIMIT 1`,
      [tripId, options.currentUserId]
    );
    if (currentMember[0]) {
      parts.push(`Текущий пользователь: ${currentMember[0].name || "без имени"} (userId: ${currentMember[0].user_id}; membershipId: ${currentMember[0].membership_id}; роль: ${currentMember[0].role})`);
    }
  }

  if (t.description) parts.push(`Описание: ${t.description}`);
  if (t.note) parts.push(`Заметка организатора: ${t.note}`);
  if (t.start_date) {
    parts.push(`Даты: ${t.start_date}${t.end_date ? ` — ${t.end_date}` : ""}`);
  }

  // departure from creation_state_json
  const departure = answers.departureLocation as Record<string, unknown> | undefined;
  if (departure?.label) {
    const lat = departure.lat;
    const lng = departure.lng;
    const coords = lat != null && lng != null ? ` (${lat}, ${lng})` : "";
    parts.push(`Исходная точка из визарда (не использовать вместо индивидуального транспортного плана): ${departure.label}${coords}`);
  } else if (departure?.city) {
    parts.push(`Исходная точка из визарда (не использовать вместо индивидуального транспортного плана): ${departure.city}`);
  }

  // travel dates from creation_state_json
  const travelDates = cs.travelDates as Record<string, unknown> | undefined;
  if (travelDates?.departureDate && (!t.start_date || !t.end_date)) {
    const dep = travelDates.departureDate;
    const ret = travelDates.returnDate;
    const flex = travelDates.flexibleDates ? " (гибкие)" : "";
    parts.push(`Даты (визард): ${dep}${ret ? ` — ${ret}` : ""}${flex}`);
  }

  // trip goals; trips made before several could be chosen have only the single one
  const chosenGoals = Array.isArray(answers.selectedTripGoals) ? answers.selectedTripGoals as string[] : [];
  const goals = (chosenGoals.length ? chosenGoals : [answers.selectedTripGoal as string | undefined]).filter(Boolean).join(", ");
  const customGoal = answers.customTripGoal as string | undefined;
  if (goals || customGoal) {
    parts.push(`Цель поездки: ${[goals, customGoal].filter(Boolean).join(": ")}`);
  }

  // transport
  const transport = answers.transport as Record<string, unknown> | undefined;
  if (transport?.preferredTransport) {
    parts.push(`Предпочитаемый транспорт: ${transport.preferredTransport}`);
  }

  // The wizard keeps the amount entered (or only suggested) there; the budget page has the current one.
  const budget = await loadBudget(tripId, options.currentUserId);
  const hasBudget = budget !== null
    && (budget.total_budget > 0 || (cs.budgetMode === "use-budget" && cs.budgetAmount === 0));
  if (budget) {
    parts.push(`Плановый бюджет: ${hasBudget ? `${budget.total_budget} ${budget.currency}` : "лимит не задан"}`);
  }

  if (t.destination) parts.push(`Направление маршрута: ${t.destination}`);

  // route_stops (day-by-day plan). Keep provenance explicit so the model does
  // not infer a city or known POI from the title of a user-created stop.
  const stops = await query<{
    id: string;
    name: string;
    description: string;
    day: number;
    time: string | null;
    stop_type: string;
    place_id: string | null;
    lat: string | null;
    lng: string | null;
    catalog_city: string | null;
    catalog_address: string | null;
    total: number;
  }>(
    `SELECT rs.id, rs.name, rs.description, rs.day, rs.time, rs.stop_type, rs.place_id,
            rs.lat::text, rs.lng::text, lc.city AS catalog_city, lc.address AS catalog_address,
            COUNT(*) OVER ()::int AS total
     FROM route_stops rs
     LEFT JOIN location_catalog lc ON lc.id = rs.place_id
     WHERE rs.trip_id = $1 AND ${REAL_STOP}
     ORDER BY rs.day, rs.position
     LIMIT ${MAX_ROWS}`,
    [tripId]
  );
  if (stops.length) {
    const describeStops = (isDetailed: boolean) =>
      stops.map((stop) => {
        const time = stop.time ? ` ${String(stop.time).slice(0, 5)}` : "";
        if (!isDetailed) {
          const origin = stop.place_id
            ? `подтверждённая точка${stop.catalog_city ? `, ${stop.catalog_city}` : ""}`
            : "пользовательская точка";
          return `День ${stop.day}${time} — ${stop.name} [${origin}]`;
        }
        const details: string[] = [];
        if (stop.place_id) {
          details.push("подтверждённая точка поездки");
          if (stop.catalog_city) details.push(`город: ${stop.catalog_city}`);
          if (stop.catalog_address) details.push(`адрес: ${stop.catalog_address}`);
        } else {
          details.push("пользовательская точка; не выводить город/тип объекта только из названия");
        }
        if (stop.lat && stop.lng) details.push(`координаты: ${stop.lat}, ${stop.lng}`);
        if (stop.stop_type) details.push(`тип маршрута: ${stop.stop_type}`);
        return `День ${stop.day}${time} — ${stop.name}${stop.description ? ` (${stop.description})` : ""} [${details.join("; ")}]`;
      });
    const details = stops.length <= DETAILED_STOPS ? describeStops(true).join("; ") : "";
    const list = details && details.length <= MAX_DETAILS_LENGTH
      ? details
      : listRows(describeStops(false), stops[0]!.total, "остановок");
    parts.push(`Остановки (по дням): ${list}`);
  } else {
    parts.push("Остановки: маршрут пока пуст");
  }

  const stopByCalendarEventId = new Map<string, (typeof stops)[number]>(
    stops.map((stop) => [`cal-stop-${tripId}-${stop.id}`, stop])
  );

  // calendar_events: the actual activity schedule required by the Alesya product contract.
  const calendarEvents = await query<{
    id: string;
    date: string;
    start_time: string | null;
    title: string;
    tag: string | null;
    type: string;
    total: number;
  }>(
    `SELECT id, date::text, start_time::text, title, tag, type, COUNT(*) OVER ()::int AS total
     FROM calendar_events
     WHERE trip_id = $1
     ORDER BY date, start_time NULLS LAST, position
     LIMIT ${MAX_ROWS}`,
    [tripId]
  );
  if (calendarEvents.length) {
    parts.push(
      `Расписание активностей: ${listRows(calendarEvents.map((event) => {
        const time = event.start_time ? String(event.start_time).slice(0, 5) : "время не указано";
        const tag = event.tag ? `, ${event.tag}` : "";
        const linkedStop = stopByCalendarEventId.get(event.id);
        const grounding = linkedStop
          ? linkedStop.place_id
            ? `связано с подтверждённой точкой${linkedStop.catalog_city ? `; город: ${linkedStop.catalog_city}` : ""}`
            : "связано с пользовательской точкой; географию не выводить только из названия"
          : "пользовательское/служебное событие; география не подтверждена названием";
        return `${event.date} ${time} — ${event.title}${tag} [${grounding}]`;
      }), calendarEvents[0]!.total, "событий")}`
    );
  } else {
    parts.push("Расписание активностей: пока пусто");
  }

  // route_legs (transport between stops)
  const legs = await query<{
    from_stop: string; to_stop: string; mode: string; duration: string; distance: string;
    from_lat: string; from_lng: string; to_lat: string; to_lng: string; total: number;
  }>(
    `SELECT rs1.name AS from_stop, rs2.name AS to_stop, rl.mode, rl.duration, rl.distance,
            rs1.lat::text AS from_lat, rs1.lng::text AS from_lng, rs2.lat::text AS to_lat, rs2.lng::text AS to_lng,
            COUNT(*) OVER ()::int AS total
     FROM route_legs rl
     JOIN route_stops rs1 ON rs1.id = rl.from_stop_id
     JOIN route_stops rs2 ON rs2.id = rl.to_stop_id
     WHERE rl.trip_id = $1
     ORDER BY rl.position
     LIMIT ${MAX_ROWS}`,
    [tripId]
  );
  if (legs.length) {
    parts.push(
      `Переезды внутри поездки (ETA локальные и ориентировочные, это не расписание рейсов): ${listRows(legs.map((l) => {
        const estimate = estimateLocalTransportBetweenCoordinates(
          { lat: Number(l.from_lat), lon: Number(l.from_lng) },
          { lat: Number(l.to_lat), lon: Number(l.to_lng) },
          routeModeForEstimate(l.mode)
        );
        if (!estimate) return `${l.from_stop} → ${l.to_stop}: ${l.mode}, ${l.duration}, ${l.distance}`;
        const via = estimate.via.length ? `, через ${estimate.via.join(" → ")}` : "";
        return `${l.from_stop} → ${l.to_stop}: ${l.mode}, ≈ ${conciseDuration(estimate.durationMinutes)}, ≈ ${Math.round(estimate.distanceKm)} км${via}, источник ${estimate.source}`;
      }), legs[0]!.total, "переездов")}`
    );
  }

  // Participant-specific arrival/departure is separate from the shared Belarus itinerary.
  const participantTransport = await query<{
    membership_id: string;
    user_id: string;
    user_name: string;
    origin_json: Record<string, unknown>;
    destination_json: Record<string, unknown>;
    return_json: Record<string, unknown>;
    outbound_at: string;
    return_at: string;
    mode: string;
    estimated_duration_minutes: number | null;
    estimated_distance_km: string | null;
    estimated_cost: string | null;
    currency: string;
    provider_source: string | null;
    status: string;
    legs_json: unknown;
  }>(
    `SELECT p.membership_id, p.user_id::text, COALESCE(u.name, '') AS user_name,
            p.origin_json, p.destination_json, p.return_json,
            to_char(p.outbound_at AT TIME ZONE 'Europe/Minsk', 'YYYY-MM-DD HH24:MI') AS outbound_at,
            to_char(p.return_at AT TIME ZONE 'Europe/Minsk', 'YYYY-MM-DD HH24:MI') AS return_at,
            p.mode, p.estimated_duration_minutes,
            p.estimated_distance_km::text, p.estimated_cost::text, p.currency,
            p.provider_source, p.status, p.legs_json
     FROM participant_travel_plans p
     JOIN users u ON u.id = p.user_id
     WHERE p.trip_id = $1
     ORDER BY p.created_at ASC`,
    [tripId]
  );
  if (participantTransport.length) {
    const lines = participantTransport.map((plan) => {
      const origin = typeof plan.origin_json?.label === "string" ? plan.origin_json.label : "не указано";
      const destination = typeof plan.destination_json?.label === "string" ? plan.destination_json.label : "не указано";
      const returnPlace = typeof plan.return_json?.label === "string" ? plan.return_json.label : origin;
      const isCurrent = Boolean(options.currentUserId && plan.user_id === options.currentUserId);
      const duration = plan.estimated_duration_minutes == null ? "время до места прибытия не рассчитано" : `до места прибытия ≈ ${plan.estimated_duration_minutes} мин`;
      const distance = plan.estimated_distance_km == null ? "расстояние до места прибытия не рассчитано" : `до места прибытия ≈ ${plan.estimated_distance_km} км`;
      const cost = plan.estimated_cost == null ? "стоимость не указана" : `${plan.estimated_cost} ${plan.currency}`;
      const rawLegs = Array.isArray(plan.legs_json) ? plan.legs_json : [];
      const legDetails = rawLegs.map((raw) => {
        if (!raw || typeof raw !== "object") return null;
        const leg = raw as Record<string, unknown>;
        const fromLeg = leg.from && typeof leg.from === "object" ? (leg.from as Record<string, unknown>) : {};
        const toLeg = leg.to && typeof leg.to === "object" ? (leg.to as Record<string, unknown>) : {};
        const fromLabel = typeof fromLeg.label === "string" ? fromLeg.label : "?";
        const toLabel = typeof toLeg.label === "string" ? toLeg.label : "?";
        const direction = leg.direction === "return" ? "обратно" : "туда";
        const legDuration = typeof leg.durationMinutes === "number" ? `≈ ${leg.durationMinutes} мин` : "время не рассчитано";
        const legDistance = typeof leg.distanceKm === "number" ? `≈ ${Math.round(leg.distanceKm)} км` : "расстояние не рассчитано";
        const source = typeof leg.providerSource === "string" ? leg.providerSource : "local-transport-model";
        return `${direction}: ${fromLabel} → ${toLabel}, ${legDuration}, ${legDistance}, ${source}`;
      }).filter((value): value is string => Boolean(value));
      const legsText = legDetails.length ? `; сегменты: ${legDetails.join(" / ")}` : "";
      return `${isCurrent ? "[ТЕКУЩИЙ ПОЛЬЗОВАТЕЛЬ] " : ""}${plan.user_name}: ${origin} → ${destination}; ${plan.mode}; отправление ${plan.outbound_at} (минское время); возвращение ${plan.return_at} (минское время) → ${returnPlace}; ${duration}; ${distance}; ${cost}; статус ${plan.status}; источник ETA ${plan.provider_source ?? "local-transport-model"}${legsText}. ETA является ориентировочной оценкой, а не расписанием рейса.`;
    });
    parts.push(`Транспорт участников (индивидуальные планы, не смешивать с переездами внутри поездки): ${lines.join(" | ")}`);
  } else {
    parts.push("Транспорт участников: индивидуальные планы пока не заполнены.");
  }

  // budget categories
  const budgetCategories = budget?.categories.filter(({ limit, spent }) => limit > 0 || spent > 0) ?? [];
  if (budget && budgetCategories.length) {
    const categoryNames: Record<string, string> = {
      transport: "Транспорт",
      accommodation: "Проживание",
      food: "Питание",
      activities: "Активности",
      insurance: "Страховка",
      souvenirs: "Сувениры",
      connectivity: "Связь",
      shopping: "Шопинг",
      other: "Прочее",
    };
    parts.push(
      `Бюджет по категориям: ${budgetCategories.map((b) => `${categoryNames[b.id] ?? b.id}: ${b.spent}${b.limit > 0 ? `/${b.limit} ${budget.currency}` : ` ${budget.currency}, лимит не задан`}`).join("; ")}`
    );
  }

  // bookings
  const bookings = await query<{ title: string; type: string; amount: number; currency: string; status: string }>(
    `SELECT title, type, COALESCE(amount, 0)::float AS amount, COALESCE(currency, 'BYN') AS currency, COALESCE(status, 'pending') AS status
     FROM trip_bookings WHERE trip_id = $1
     ORDER BY created_at DESC LIMIT 8`,
    [tripId]
  );
  if (bookings.length) {
    const statusLabels: Record<string, string> = { confirmed: "подтв.", pending: "ожид.", cancelled: "отмен." };
    parts.push(
      `Бронирования: ${bookings.map((b) => `${b.title} (${b.type}, ${b.amount} ${b.currency}, ${statusLabels[b.status] ?? b.status})`).join("; ")}`
    );
  }

  // members with preferences
  const members = await query<{ name: string; role: string; preferences: unknown }>(
    `SELECT COALESCE(u.name, '') AS name,
            COALESCE(m.role, 'member') AS role,
            m.preferences_json AS preferences
     FROM trip_members m
     LEFT JOIN users u ON u.id = m.user_id
     WHERE m.trip_id = $1
     LIMIT 20`,
    [tripId]
  );
  if (members.length) {
    const memberLines = members.map((m) => {
      const prefs = m.preferences as Record<string, unknown> | null;
      const extras: string[] = [];
      if (prefs?.dietaryRestrictions) extras.push(`диета: ${prefs.dietaryRestrictions}`);
      if (prefs?.activityLevel) extras.push(`активность: ${prefs.activityLevel}`);
      if (prefs?.bringing) extras.push(`везёт: ${prefs.bringing}`);
      return extras.length
        ? `${m.name} (${m.role} — ${extras.join(", ")})`
        : `${m.name} (${m.role})`;
    });
    parts.push(`Участники (${members.length}): ${memberLines.join("; ")}`);
  }

  // selected locations
  const selections = await query<{ name: string; description: string; total: number }>(
    `SELECT name, description, COUNT(*) OVER ()::int AS total
     FROM trip_location_selections WHERE trip_id = $1
     ORDER BY position ASC NULLS LAST, selection_id
     LIMIT 10`,
    [tripId]
  );
  if (selections.length) {
    parts.push(
      `Выбранные места: ${listRows(selections.map((s) => `${s.name}${s.description ? ` — ${s.description}` : ""}`), selections[0]!.total, "мест")}`
    );
  }

  const currentCity = await cityLookup;
  parts.splice(1, 0, `Текущий город пользователя: ${currentCity ?? "не определён"}`);
  return {
    context: parts.join("\n"),
    currentCity,
    budget: budget && hasBudget ? { amount: budget.total_budget, currency: budget.currency } : null,
  };
}


export async function fetchTripContextSnapshot(
  tripId: string,
  options: TripContextOptions
): Promise<AlesyaTripContextSnapshot | null> {
  const trip = await buildTripContext(tripId, options);
  if (!trip) return null;
  // Return an explicit, finite authoritative inventory for route reductions.
  // Request one extra row to detect truncation and fail closed if incomplete.
  const stopRows = await query<{
    id: string; name: string; day: number; time: string | null;
  }>(
    `SELECT rs.id::text, rs.name, rs.day, rs.time::text FROM route_stops rs
     WHERE rs.trip_id = $1 AND ${REAL_STOP} ORDER BY rs.day, rs.position LIMIT 101`,
    [tripId]
  );
  return {
    ...trip,
    routeStops: stopRows.slice(0, 100).map((stop) => ({
      id: stop.id, name: stop.name, day: Number(stop.day), time: stop.time,
    })),
    routeStopsComplete: stopRows.length <= 100,
  };
}
