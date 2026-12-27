import { eventYear, isListedEvent, type AppEvent } from "@/landing/data/eventsData";
import { researchedEvents } from "@/landing/data/researchedEvents";
import { ANNUAL_EVENT_GUIDELINES } from "@/lib/eventGuidelines";

/**
 * The verified historical event snapshot is an encyclopaedia of 179 recurring
 * event series. Its source dates are edition-specific, not confirmed schedules
 * for the user's current or future travel year.
 */
export interface AnnualEventSearchOptions {
  startDate?: string | null;
  endDate?: string | null;
  destination?: string | null;
  currentCity?: string | null;
  limit?: number;
  /** Already published CMS events merged with the 179 source cards, when available. */
  events?: AppEvent[];
}

const IGNORED_QUERY_WORDS = new Set([
  "про", "это", "как", "что", "где", "когда", "мне", "нам", "можно", "будет",
  "будут", "есть", "подскажи", "расскажи", "расскажите", "пожалуйста", "какие",
  "какой", "какая", "хочу", "хотим", "список", "найди", "узнай", "событий",
  "события", "событие", "мероприятий", "мероприятия", "мероприятие", "года",
  "год", "году", "этот", "следующий", "поездка", "поездке", "беларуси",
  "все", "интересные", "всех", "нас", "вот", "для", "the", "and", "with",
  "what", "when", "where", "about", "please", "event", "events", "festival", "festivals",
  "2024", "2025", "2026", "2027", "2028", "2029", "2030",
]);

/** Words of any question about events: they say that an event is meant, not which one. */
const GENERIC_STEMS = /^(?:беларус|белорус|фестивал|фестывал|мероприят|мерапрыемств|событи|падзе[іяй]|культурн|проход|происход|состо[ия]|адбыва|поездк|паездк|путешеств|падарож|врем[яе]|час(?:у|ом)?$|наш|ваш|групп|ежегодн|belarus|trip|travel|during|take|place|happen|our)/iu;

const EVENT_INTENT = /(?:событи|мероприят|фестивал|праздник|концерт|ярмарк|обряд|форум|конкурс|(?<!\p{L})бал(?:а|у|ы|ом|е|ов|ь|і)?(?!\p{L})|выставк|календар|афиш|event|festival|concert|фестывал|фэст|мерапрыемств|падзе[іяй]|кірмаш|канцэрт|(?<!\p{L})свят(?:а|ы|аў|ах)(?!\p{L})|节日|节庆|活动)/iu;
const TRIP_WORDS = /поездк|путешеств|паездк|падарож|наш\p{L}*\s+дат|в\s+эти\s+(?:дни|дат)|(?:пока|пакуль)\s+мы|у\s+гэтыя\s+(?:дні|дат)|trip|travel|journey|(?:our|these|those)\s+(?:dates|days)|while\s+we|旅行|旅程|行程/iu;

function normalized(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
}

function isIgnorable(token: string): boolean {
  return token.length < 3 || IGNORED_QUERY_WORDS.has(token) || GENERIC_STEMS.test(token);
}

function significantTokens(value: string, max = 26): string[] {
  return [...new Set(normalized(value).split(" ").filter((token) => !isIgnorable(token)))].slice(0, max);
}

function tokenMatches(haystack: string[], needle: string): boolean {
  return haystack.some((token) => token === needle || (
    needle.length >= 5 && token.length >= 5 && token.slice(0, 5) === needle.slice(0, 5)
  ));
}

// Every name starts a word: «самая» is not May, «абсолютно» is not February, «красавица» is not April.
// «Мае» counts only after «в», «и», «или», because in Belarusian it means "has"; "we may" is not the month either.
const MONTHS: Array<[RegExp, number]> = [
  [/(?<!\p{L})(?:январ|студз|januar)/iu, 1], [/(?<!\p{L})(?:феврал|лют(?:ы|ага|ым)(?!\p{L})|februar)/iu, 2],
  [/(?<!\p{L})(?:март|сакав|march)/iu, 3], [/(?<!\p{L})(?:апрел|красавік|april)/iu, 4],
  [/(?<!\p{L})(?:ма[йяі](?!\p{L})|(?<=(?<!\p{L})(?:в|и|или)\s)мае(?!\p{L})|майск|травен|траўн|(?<!(?:i|we|you|they|that)\s)may(?!\p{L}|\s+(?:i|we|be|not|have)\b))/iu, 5], [/(?<!\p{L})(?:июн|чэрвен|june)/iu, 6],
  [/(?<!\p{L})(?:июл|ліпен|july)/iu, 7], [/(?<!\p{L})(?:август(?!овск\p{L}*\s+канал)|жні(?:вен|ўн)|august)/iu, 8],
  [/(?<!\p{L})(?:сентябр|верас(?:ен|н)|september)/iu, 9], [/(?<!\p{L})(?:октябр|кастрыч|october)/iu, 10],
  [/(?<!\p{L})(?:ноябр|лістапад|november)/iu, 11], [/(?<!\p{L})(?:декабр|снеж(?:ан|ня|ні)|december)/iu, 12],
];

function queryMonths(question: string): Set<number> {
  const result = new Set<number>();
  for (const [pattern, month] of MONTHS) {
    if (pattern.test(question)) result.add(month);
  }
  for (const [, month] of question.matchAll(/(十[一二]?|[一二三四五六七八九]|(?<!\d)(?:1[0-2]|0?[1-9]))月/gu)) {
    // 十一 is ten and one.
    result.add(Number(month) || [...month!].reduce((sum, digit) => sum + "一二三四五六七八九十".indexOf(digit) + 1, 0));
  }
  return result;
}

function eventMonths(event: AppEvent): Set<number> {
  const result = new Set<number>();
  for (const date of [event.eventDate, event.eventEndDate]) {
    if (typeof date !== "string") continue;
    const match = date.match(/^\d{4}-(\d{2})-\d{2}/);
    if (match) result.add(Number(match[1]));
  }
  // Month in prose is supplemental if no structured date exists.
  if (!result.size) for (const month of queryMonths(`${event.dateLabel ?? ""} ${event.sourceDateRaw ?? ""}`)) result.add(month);
  return result;
}

function tripMonths(options: AnnualEventSearchOptions): Set<number> {
  const months = new Set<number>();
  const start = options.startDate?.slice(0, 10);
  const end = options.endDate?.slice(0, 10) || start;
  if (!start || !end || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return months;
  const first = new Date(`${start}T12:00:00Z`);
  const last = new Date(`${end}T12:00:00Z`);
  if (!Number.isFinite(first.getTime()) || !Number.isFinite(last.getTime()) || last < first) return months;
  if (last.getTime() - first.getTime() > 93 * 86_400_000) return months;
  for (const cursor = new Date(first); cursor <= last; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    months.add(cursor.getUTCMonth() + 1);
  }
  return months;
}

/** Compares days of the year: the known edition is of another year, and a trip may run over New Year. */
function isDuringTrip(event: AppEvent, options: AnnualEventSearchOptions): boolean {
  const monthDays = (from?: string | null, to?: string | null): Array<[string, string]> => {
    const [start, end] = [from, to || from].map((date) => date?.match(/^\d{4}-(\d{2}-\d{2})/)?.[1]);
    if (!start || !end) return [];
    return start <= end ? [[start, end]] : [[start, "12-31"], ["01-01", end]];
  };
  const trip = monthDays(options.startDate, options.endDate);
  return monthDays(event.eventDate, event.eventEndDate)
    .some(([start, end]) => trip.some(([first, last]) => start <= last && first <= end));
}

export interface AnnualEventMatch {
  event: AppEvent;
  score: number;
}

export function findAnnualEventMatches(question: string, options: AnnualEventSearchOptions = {}): AnnualEventMatch[] {
  const query = normalized(question);
  const words = significantTokens(question);
  const requestedMonths = queryMonths(question);
  const monthsOfTrip = tripMonths(options);
  const seasonalMonths = requestedMonths.size ? requestedMonths : monthsOfTrip;
  const events = (options.events ?? researchedEvents).filter(isListedEvent);

  // "What is on during our trip" or "in July": the dates choose the events, the words only order them.
  const isPeriodQuestion = EVENT_INTENT.test(question)
    && seasonalMonths.size > 0
    && (requestedMonths.size > 0 || words.length === 0 || TRIP_WORDS.test(question));
  const otherMonths = [...requestedMonths].filter((month) => !monthsOfTrip.has(month));
  const asksAboutTrip = requestedMonths.size === 0
    || (TRIP_WORDS.test(question) && otherMonths.length < requestedMonths.size);
  const duringTrip = new Set(EVENT_INTENT.test(question) && monthsOfTrip.size ? events.filter((event) => !hasNoSeason(event) && isDuringTrip(event, options)) : []);
  const isInPeriod = (event: AppEvent) => {
    if (hasNoSeason(event)) return false;
    const months = eventMonths(event);
    if (otherMonths.some((month) => months.has(month))) return true;
    if (asksAboutTrip && duringTrip.size) return duringTrip.has(event);
    return [...seasonalMonths].some((month) => months.has(month));
  };
  const titleTokensOf = (event: AppEvent) => significantTokens(`${event.title} ${(event.aliases ?? []).join(" ")}`);
  // A word of one or two titles, and of no popular place, names an event: "Купалье", not "Минск".
  const isRare = (word: string, tokensOf: (event: AppEvent) => string[]) =>
    events.filter((event) => tokenMatches(tokensOf(event), word)).length <= 2;
  const names = isPeriodQuestion
    ? words.filter((word) => word.length > 3 && !EVENT_INTENT.test(word) && !queryMonths(word).size
      && isRare(word, titleTokensOf) && isRare(word, (event) => significantTokens(event.location ?? "")))
    : [];
  const isNamed = (event: AppEvent) => names.some((word) => tokenMatches(titleTokensOf(event), word));

  const ranked = events.map((event) => {
    const title = normalized(`${event.title} ${(event.aliases ?? []).join(" ")}`);
    const titleTokens = significantTokens(title);
    const ownLocationTokens = significantTokens(event.location ?? "");
    const categoryTokens = significantTokens(`${event.category ?? ""} ${event.normalizedCategory ?? ""} ${event.officialCategory ?? ""}`);
    const descriptionTokens = significantTokens(`${event.description ?? ""} ${event.organizer ?? ""} ${event.researchNote ?? ""}`, 500);
    let titleHits = 0;
    let locationHits = 0;
    let categoryHits = 0;
    let detailsHits = 0;
    for (const word of words) {
      if (tokenMatches(titleTokens, word)) titleHits++;
      else if (tokenMatches(ownLocationTokens, word)) locationHits++;
      else if (tokenMatches(categoryTokens, word)) categoryHits++;
      else if (tokenMatches(descriptionTokens, word)) detailsHits++;
    }
    const nameMatches = titleHits > 0;
    let score = titleHits * 10 + locationHits * 5 + categoryHits * 3 + detailsHits;
    if (query && title.includes(query) && query.length >= 5) score += 35;
    if (nameMatches && titleHits >= Math.min(2, words.length)) score += 12;
    const monthMatch = [...seasonalMonths].some((month) => eventMonths(event).has(month));
    if (monthMatch) score += requestedMonths.size ? 12 : 2;
    if (duringTrip.has(event)) score += asksAboutTrip ? 12 : 4;
    // A city in the trip context can help rank actual festival recommendations.
    // Never treat the raw trip destination as if it were an event location.
    const destinationWords = significantTokens(options.currentCity || options.destination || "");
    if (destinationWords.some((word) => tokenMatches(ownLocationTokens, word))) score += 3;
    const hasDirectMatch = Boolean(nameMatches || locationHits || categoryHits || detailsHits);
    const include = isPeriodQuestion ? isInPeriod(event) || isNamed(event) : hasDirectMatch;
    return { event, score, include };
  });

  const found = ranked.filter((item) => item.include && item.score > 0)
    .sort((a, b) => b.score - a.score || (a.event.sourceIndex ?? 999) - (b.event.sourceIndex ?? 999));
  // An event asked for by name belongs to the answer even when it is held at another time.
  const atAnotherTime = isPeriodQuestion ? found.filter(({ event }) => !isInPeriod(event)) : [];
  return [...atAnotherTime.slice(0, 2), ...found.filter((item) => !atAnotherTime.includes(item))]
    .slice(0, Math.max(1, Math.min(8, options.limit ?? 5)))
    .map(({ event, score }) => ({ event, score }));
}

/** An event that an editor has published and that is not over yet. */
function isUpcoming(event: AppEvent): boolean {
  const lastDay = (event.eventEndDate || event.eventDate)?.slice(0, 10);
  return event.status === "published" && Boolean(lastDay && lastDay >= new Date().toISOString().slice(0, 10));
}

/** A ceremony of one past year is history: asked for by name it is told, but it answers no question about dates. */
function hasNoSeason(event: AppEvent): boolean {
  return Boolean(event.oneOff) && !isUpcoming(event);
}

function renderEvent(event: AppEvent): string {
  // The day decides which edition it is: an editor changes the day and never sees the source year.
  const refYear = eventYear(event);
  const upcoming = isUpcoming(event);
  const kind = event.oneOff ? "разовое мероприятие, не повторяется" : "периодически проводимое мероприятие";
  const contacts = [event.phone, event.email].filter(Boolean).join(", ");
  const sources = (event.sources ?? []).slice(0, 5).join("; ");
  return [
    `• [событие №${event.sourceIndex ?? event.sourceRow ?? "?"}] ${event.title}`,
    upcoming ? "мероприятие с подтверждённой датой" : `${kind}${refYear ? `; справка по выпуску ${refYear} года` : ""}`,
    event.edition ? `выпуск: ${event.edition}` : null,
    event.eventDate ? `подтверждённая дата${upcoming || !refYear ? "" : ` выпуска ${refYear}`}: ${event.eventDate}${event.eventEndDate ? ` — ${event.eventEndDate}` : ""}` : null,
    event.eventTime ? `время в справочных данных: ${event.eventTime}` : null,
    event.location ? `место в справочных данных: ${event.location}` : null,
    event.category ? `категория: ${event.category}` : null,
    event.normalizedCategory ? `тип: ${event.normalizedCategory}` : null,
    event.description ? `программа/описание проверенного выпуска: ${event.description.slice(0, 1600)}` : null,
    event.organizer ? `организатор: ${event.organizer}` : null,
    event.price ? `цена в источниках: ${event.price}` : null,
    contacts ? `контакты: ${contacts}` : null,
    event.contactInfo ? `заметка о контактах: ${event.contactInfo.slice(0, 600)}` : null,
    event.researchNote ? `исследовательская оговорка: ${event.researchNote.slice(0, 750)}` : null,
    event.link ? `источник: ${event.link}` : null,
    sources ? `другие источники: ${sources}` : null,
  ].filter(Boolean).join(" | ");
}

export function needsAnnualEventKnowledge(question: string, events: AppEvent[] = researchedEvents): boolean {
  return EVENT_INTENT.test(question)
    || findAnnualEventMatches(question, { limit: 1, events }).some((match) => match.score >= 19);
}

export function buildAnnualEventKnowledgeForAlesya(question: string, options: AnnualEventSearchOptions = {}): string {
  const matches = findAnnualEventMatches(question, options);
  if (matches.length === 0) {
    return [...ANNUAL_EVENT_GUIDELINES, "По текущему запросу точных совпадений нет — не выдумывай названия, предложи уточнить тему, город или месяц, если речь о мероприятиях."].join("\n");
  }
  return [...ANNUAL_EVENT_GUIDELINES, `Найдено подходящих карточек: ${matches.length}. Ниже подробности из проверенного исторического реестра:`, ...matches.map(({ event }) => renderEvent(event))].join("\n");
}
