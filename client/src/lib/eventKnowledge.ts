import { eventYear, type AppEvent } from "@/landing/data/eventsData";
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
  "год", "году", "этот", "следующий", "поездка", "поездке", "Беларуси",
  "все", "интересные", "всех", "нас", "вот", "для", "the", "and", "with",
  "what", "when", "where", "about", "please", "event", "events", "festival", "festivals",
  "2024", "2025", "2026", "2027", "2028", "2029", "2030",
]);

function normalized(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
}

function isIgnorable(token: string): boolean {
  return token.length < 3 || IGNORED_QUERY_WORDS.has(token);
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
// «Мае» counts only after «в», because in Belarusian it means "has".
const MONTHS: Array<[RegExp, number]> = [
  [/(?<!\p{L})(?:январ|студз|januar)/iu, 1], [/(?<!\p{L})(?:феврал|лют(?:ы|ага|ым)(?!\p{L})|februar)/iu, 2],
  [/(?<!\p{L})(?:март|сакав|march)/iu, 3], [/(?<!\p{L})(?:апрел|красаві|april)/iu, 4],
  [/(?<!\p{L})(?:ма[йяі](?!\p{L})|(?<=(?<!\p{L})в\s)мае(?!\p{L})|майск|травен|траўн|may(?!\p{L}|\s+(?:i|we|be|not|have)\b))/iu, 5], [/(?<!\p{L})(?:июн|чэрвен|june)/iu, 6],
  [/(?<!\p{L})(?:июл|ліпен|july)/iu, 7], [/(?<!\p{L})(?:август(?!овск\p{L}*\s+канал)|жні(?:вен|ўн)|august)/iu, 8],
  [/(?<!\p{L})(?:сентябр|верас(?:ен|н)|september)/iu, 9], [/(?<!\p{L})(?:октябр|кастрыч|october)/iu, 10],
  [/(?<!\p{L})(?:ноябр|лістапад|november)/iu, 11], [/(?<!\p{L})(?:декабр|снеж(?:ан|ня|ні)|december)/iu, 12],
];

function queryMonths(question: string): Set<number> {
  const result = new Set<number>();
  for (const [pattern, month] of MONTHS) {
    if (pattern.test(question)) result.add(month);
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

export interface AnnualEventMatch {
  event: AppEvent;
  score: number;
}

export function findAnnualEventMatches(question: string, options: AnnualEventSearchOptions = {}): AnnualEventMatch[] {
  const query = normalized(question);
  const words = significantTokens(question);
  const requestedMonths = queryMonths(question);
  const seasonalMonths = requestedMonths.size ? requestedMonths : tripMonths(options);
  const explicitEventIntent = /(?:событи|мероприят|фестивал|праздник|концерт|ярмарк|обряд|форум|конкурс|(?<!\p{L})бал(?:а|у|ы|ом|е|ов)?(?!\p{L})|выставк|календар|афиш|event|festival|concert)/iu.test(question);
  const hasMonthIntent = requestedMonths.size > 0 && explicitEventIntent;
  const genericEventRequest = explicitEventIntent && words.length === 0;
  const ranked = (options.events ?? researchedEvents).map((event) => {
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
    // A city in the trip context can help rank actual festival recommendations.
    // Never treat the raw trip destination as if it were an event location.
    const destinationWords = significantTokens(options.currentCity || options.destination || "");
    if (destinationWords.some((word) => tokenMatches(ownLocationTokens, word))) score += 3;
    const hasDirectMatch = Boolean(nameMatches || locationHits || categoryHits || detailsHits);
    const include = hasDirectMatch || (genericEventRequest && monthMatch) || (hasMonthIntent && monthMatch);
    return { event, score, include };
  });

  return ranked.filter((item) => item.include && item.score > 0)
    .sort((a, b) => b.score - a.score || (a.event.sourceIndex ?? 999) - (b.event.sourceIndex ?? 999))
    .slice(0, Math.max(1, Math.min(8, options.limit ?? 5)))
    .map(({ event, score }) => ({ event, score }));
}

function renderEvent(event: AppEvent): string {
  // The day decides which edition it is: an editor changes the day and never sees the source year.
  const refYear = eventYear(event);
  const lastDay = (event.eventEndDate || event.eventDate)?.slice(0, 10);
  const upcoming = event.status === "published" && Boolean(lastDay && lastDay >= new Date().toISOString().slice(0, 10));
  const contacts = [event.phone, event.email].filter(Boolean).join(", ");
  const sources = (event.sources ?? []).slice(0, 5).join("; ");
  return [
    `• [событие №${event.sourceIndex ?? event.sourceRow ?? "?"}] ${event.title}`,
    upcoming ? "мероприятие с подтверждённой датой" : `периодически проводимое мероприятие${refYear ? `; справка по выпуску ${refYear} года` : ""}`,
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
  return /(?:событи|мероприят|фестивал|праздник|концерт|ярмарк|обряд|форум|конкурс|(?<!\p{L})бал(?:а|у|ы|ом|е|ов)?(?!\p{L})|выставк|календар|афиш|event|festival|concert)/iu.test(question)
    || findAnnualEventMatches(question, { limit: 1, events }).some((match) => match.score >= 19);
}

export function buildAnnualEventKnowledgeForAlesya(question: string, options: AnnualEventSearchOptions = {}): string {
  const matches = findAnnualEventMatches(question, options);
  if (matches.length === 0) {
    return [...ANNUAL_EVENT_GUIDELINES, "По текущему запросу точных совпадений нет — не выдумывай названия, предложи уточнить тему, город или месяц, если речь о мероприятиях."].join("\n");
  }
  return [...ANNUAL_EVENT_GUIDELINES, `Найдено подходящих карточек: ${matches.length}. Ниже подробности из проверенного исторического реестра:`, ...matches.map(({ event }) => renderEvent(event))].join("\n");
}
