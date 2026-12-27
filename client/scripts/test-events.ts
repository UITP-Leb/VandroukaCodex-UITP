/** Behaviour of the event calendar, of the public CMS event answer and of Alesya's event knowledge. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  allEvents,
  annualDateIsOpen,
  annualEventDateNotice,
  categoriesWithEvents,
  curateCalendarEvents,
  eventDateConfirmedForYear,
  eventsForCalendarSelectionAcrossYears as select,
  isAnnualSourceEvent,
  isListedEvent,
  type AppEvent,
} from "../src/landing/data/eventsData";
import { researchedEvents } from "../src/landing/data/researchedEvents";
import eventsDocument from "../src/landing/data/eventsDocument2024.json";
import { buildCalendarDays, formatEventDate, upcomingMonthIndex } from "../src/landing/lib/calendar";
import { formatLocaleDate } from "../src/i18n/formatDate";
import { BROWSER_LOCALE_TAGS } from "../src/i18n/locales";
import { addCalendarEventToTrip, canAddEventToRoute, eventHasRouteCoordinates, tripForEvent } from "../src/lib/calendarEventRoute";
import { formatDisplayDate } from "../src/lib/dateUtils";
import { formatFullTime } from "../src/components/chat/groupChatFormat";
import { useTripsStore, type Trip } from "../src/store/tripsStore";
import { alesyaEventsFromRows, publicEventsFromRows } from "../src/lib/cmsEventRows";
import {
  buildAnnualEventKnowledgeForAlesya,
  findAnnualEventMatches,
  needsAnnualEventKnowledge,
} from "../src/lib/eventKnowledge";

// The server branch of the message loader reads the texts of all languages with require().
Object.assign(globalThis, { require: createRequire(new URL("../src/i18n/messages.ts", import.meta.url)) });
const { localizeEvent } = await import("../src/i18n/eventLocalization");

let passed = 0;
function test(name: string, run: () => void) {
  run();
  passed += 1;
  console.log(`PASS ${name}`);
}

const day = (year: number, month: number, date: number) => new Date(year, month - 1, date, 12);
const base = researchedEvents.find((event) => event.sourceIndex === 150)!;
assert.ok(base, "source record 150 is part of the calendar");
const variant = (values: Partial<AppEvent>): AppEvent => ({ ...base, ...values });

test("the calendar keeps 179 source records with unique ids, all recurring but the ceremonies of one year", () => {
  assert.equal(allEvents.length, 179);
  assert.equal(new Set(allEvents.map((event) => event.id)).size, 179);
  assert.deepEqual(allEvents.filter((event) => !isAnnualSourceEvent(event)).map((event) => event.sourceIndex), [22, 105, 178]);
  assert.equal(isAnnualSourceEvent(variant({ sourceIndex: 180 })), false);
  const seasonal = [2, 7, 12].flatMap((month) => select(allEvents, day(2027, month, 27), [], 179).events);
  assert.ok(seasonal.length > 0 && !seasonal.some((event) => event.oneOff));
});
test("a festival that the source lists twice is shown once", () => {
  const second = allEvents.filter((event) => !isListedEvent(event));
  assert.deepEqual(second.map((event) => event.sourceIndex), [13, 79]);
  for (const event of second) {
    const main = allEvents.find((item) => item.id === event.duplicateOf);
    assert.ok(main && isListedEvent(main), event.id);
  }
  const edited = curateCalendarEvents([variant({ id: "cms-79", sourceIndex: 79, sourceRow: 79, eventDate: null, eventEndDate: null, status: "published", verificationStatus: "verified" })]);
  assert.ok(isListedEvent(edited.find((event) => event.sourceIndex === 79)!));
});
test("texts of the cards hold no working notes and no year of another edition", () => {
  const note = /надежн(ых|о)|источник(ах|и|ов) |подтвержд[её]н|уточнен[ао]|постфактум|BelTripPlanner|reliabl|sources|confirmed for|not confirmed|unconfirmed|крыніцах|пацверджан|可靠|尚未|证实|официальный перечень|национальном каталоге|календарь событий|программе анонса|итоговым материалам|official list|national catalogue|events calendar|афіцыйны спіс|нацыянальным каталогу|каляндар падзей|у анонсе|国家目录|活动日历|官方预告|品牌名录/i;
  for (const event of allEvents) {
    assert.doesNotMatch(event.title, /»»|[:.]$/, event.id);
    if (!event.oneOff) assert.doesNotMatch(event.title, /20\d\d/, event.id);
    for (const locale of ["ru", "be", "en", "zh"] as const) {
      const { title, description, location = "", organizer = "", dateLabel = "" } = localizeEvent(event, locale);
      assert.doesNotMatch([title, description, location, organizer, dateLabel].join(" | "), note, `${event.id} ${locale}`);
      if (locale !== "ru") assert.ok(title !== event.title || locale === "be", `${event.id} ${locale}`);
    }
  }
});
test("every record has a title, a category and an image of its own site", () => {
  for (const event of allEvents) {
    assert.ok(event.title.trim() && event.category.trim(), event.id);
    assert.match(event.image, /^\//, event.id);
  }
});
test("a 2024 date is not presented as a confirmed 2027 date", () => {
  assert.equal(eventDateConfirmedForYear(base, 2027), false);
  assert.equal(eventDateConfirmedForYear(base, 2024), true);
});
test("a past edition is offered for its season, never for an exact day", () => {
  for (const date of [1, 12, 28]) {
    const result = select([base], day(2027, 10, date));
    assert.equal(result.mode, "seasonal");
    assert.equal(result.events[0]?.sourceIndex, 150);
  }
});
test("a verified edition of the selected year keeps its exact date", () => {
  const edition = variant({ id: "edition-2027", eventDate: "2027-10-12", eventEndDate: null, sourceYear: 2027, sourceRow: 150, status: "published" });
  const result = select([base, edition], day(2027, 10, 12));
  assert.equal(result.mode, "day");
  assert.deepEqual(result.events.map((event) => event.id), ["edition-2027"]);
});
test("a confirmed edition replaces the seasonal record on other days", () => {
  const edition = variant({ id: "edition-2027", eventDate: "2027-10-19", eventEndDate: null, sourceYear: 2027, sourceRow: 150, status: "published" });
  const result = select([base, edition], day(2027, 10, 12));
  assert.equal(result.mode, "nearest");
  assert.equal(result.events[0]?.id, "edition-2027");
  assert.ok(!result.events.some((event) => event.id === base.id));
});
test("an event known only by month stays seasonal", () => {
  const monthOnly = variant({ id: "month", eventDate: null, eventEndDate: null, monthIndex: 3, sourceDateRaw: "апрель", dateLabel: "апрель" });
  const result = select([monthOnly], day(2031, 4, 9));
  assert.equal(result.mode, "seasonal");
  assert.equal(result.events[0]?.id, "month");
});
test("a festival across New Year appears in both months only", () => {
  const cross = variant({ id: "cross", eventDate: "2024-12-31", eventEndDate: "2025-01-02", sourceYear: 2024 });
  assert.equal(select([cross], day(2030, 12, 2)).mode, "seasonal");
  assert.equal(select([cross], day(2030, 1, 2)).mode, "seasonal");
  assert.equal(select([cross], day(2030, 2, 2)).events.length, 0);
});
test("a one-off published event is not repeated in later years", () => {
  const oneOff = variant({ id: "one-off", sourceIndex: undefined, sourceRow: undefined, sourceYear: 2024, eventDate: "2024-10-12", status: "published" });
  assert.equal(select([oneOff], day(2027, 10, 12)).events.length, 0);
});
test("the category filter and the limit apply", () => {
  const events = [base, variant({ id: "another", sourceIndex: 151, sourceRow: 151, category: "СПОРТИВНЫЙ" })];
  assert.equal(select(events, day(2027, 10, 2), [], 1).events.length, 1);
  assert.equal(select(events, day(2027, 10, 2), ["heritage"]).events.length, 1);
  assert.equal(select(events, day(2027, 10, 2), ["active"]).events[0]?.id, "another");
});
test("every offered category leads to events", () => {
  const categories = categoriesWithEvents(allEvents);
  assert.ok(categories.includes("active") && !categories.includes("hunting"));
  for (const category of categories) {
    const found = Array.from({ length: 12 }, (_, month) => select(allEvents, day(2027, month + 1, 15), [category]).events).flat();
    assert.ok(found.length > 0, category);
  }
});
test("the calendar page can reach every recurring record, nearest to the chosen day first", () => {
  const listed = allEvents.filter(isListedEvent);
  const seen = new Set<string>();
  for (let month = 1; month <= 12; month += 1) {
    for (const event of select(listed, day(2027, month, 1), [], listed.length).events) seen.add(event.id);
  }
  assert.deepEqual(listed.filter((event) => isAnnualSourceEvent(event) && !seen.has(event.id)).map((event) => event.id), []);

  const late = select(listed, day(2027, 6, 28), [], 3).events;
  for (const event of late) assert.match(event.eventDate ?? "", /-06-(2[3-9]|30)$/, event.id);
  assert.notDeepEqual(late.map((event) => event.id), select(listed, day(2027, 6, 2), [], 3).events.map((event) => event.id));
});
test("in December the wheel and the search for the nearest date reach January", () => {
  const days = buildCalendarDays(2026);
  const today = day(2026, 12, 20);
  const january = days[upcomingMonthIndex(days, 0, today)]!;
  assert.deepEqual([january.year, january.month, january.date], [2027, 0, 1]);
  const december = days[upcomingMonthIndex(days, 11, today)]!;
  assert.deepEqual([december.year, december.month, december.date], [2026, 11, 1]);
  assert.ok(days.every((item, index) => item.index === index));

  const edition = variant({ id: "january", sourceIndex: undefined, sourceRow: undefined, sourceYear: 2027, eventDate: "2027-01-06", eventEndDate: null, status: "published" });
  assert.equal(select([edition], today).events[0]?.id, "january");
  assert.equal(select([edition], day(2027, 1, 6)).mode, "day");
});
test("a confirmed event is found from every day of its month, a coming one before the seasonal records", () => {
  const edition = variant({ id: "confirmed", sourceIndex: undefined, sourceRow: undefined, sourceYear: 2027, eventDate: "2027-01-06", eventEndDate: null, status: "published" });
  const january = (date: number, limit = 200) => select([...allEvents, edition], day(2027, 1, date), [], limit).events.map((event) => event.id);
  assert.equal(january(1, 3)[0], "confirmed");
  assert.equal(january(6, 3)[0], "confirmed");
  assert.equal(january(20).at(-1), "confirmed");
  assert.ok(!january(20, 3).includes("confirmed"));
  assert.ok(!select([...allEvents, edition], day(2027, 2, 1), [], 200).events.some((event) => event.id === "confirmed"));
});
test("the notice about an open date spares a confirmed date of the next year", () => {
  const edition = variant({ id: "edition-2027", eventDate: "2027-01-06", eventEndDate: null, sourceYear: 2027, status: "published" });
  assert.equal(annualDateIsOpen(edition, 2026), false);
  assert.equal(annualDateIsOpen(edition, 2027), false);
  assert.equal(annualDateIsOpen(edition, 2028), true);
  assert.equal(annualDateIsOpen(base, 2027), true);
  assert.equal(annualDateIsOpen(variant({ sourceIndex: undefined, sourceRow: undefined }), 2027), false);
});
test("a later year offers a series once, by its newest edition", () => {
  const edition = variant({ id: "edition-2026", eventDate: "2026-10-10", eventEndDate: null, sourceYear: 2026, sourceRow: 150, status: "published" });
  const ids = (year: number, source: AppEvent[]) => select(source, day(year, 10, 1)).events.map((event) => event.id);
  assert.deepEqual(ids(2027, [base, edition]), ["edition-2026"]);
  assert.deepEqual(ids(2026, [base, edition]), ["edition-2026"]);
  // An edition of which not even the month is known cannot stand for the series.
  const unknown = variant({ id: "edition-2026", eventDate: null, eventEndDate: null, sourceYear: 2026, sourceRow: 150, monthIndex: undefined, dateLabel: "", sourceDateRaw: "" });
  assert.deepEqual(ids(2027, [base, unknown]), [base.id]);
});
test("the unconfirmed-date notice exists in four languages", () => {
  const notices = ["ru", "en", "be", "zh"].map(annualEventDateNotice);
  assert.equal(new Set(notices).size, 4);
  for (const notice of notices) assert.ok(notice.length > 8);
});
test("only points inside Belarus can become route stops", () => {
  assert.equal(eventHasRouteCoordinates(variant({ latitude: 53.9, longitude: 27.56 })), true);
  assert.equal(eventHasRouteCoordinates(variant({ latitude: 0, longitude: 0 })), false);
  assert.equal(eventHasRouteCoordinates(variant({ latitude: null, longitude: null })), false);
});
test("only a confirmed edition that is not over is offered for a route", () => {
  const today = day(2026, 12, 25);
  const point = { latitude: 53.9, longitude: 27.56 };
  assert.ok(!allEvents.some((event) => canAddEventToRoute(event, today)));
  assert.equal(canAddEventToRoute(variant({ ...point, eventDate: "2027-05-10", eventEndDate: null }), today), true);
  assert.equal(canAddEventToRoute(variant({ ...point, eventDate: "2026-12-20", eventEndDate: "2026-12-25" }), today), true);
  assert.equal(canAddEventToRoute(variant({ ...point, eventDate: "2026-12-20", eventEndDate: "2026-12-24" }), today), false);
  assert.equal(canAddEventToRoute(variant({ ...point, eventDate: null, eventEndDate: null }), today), false);
  assert.equal(canAddEventToRoute(variant({ latitude: null, longitude: null, eventDate: "2027-05-10" }), today), false);
});
test("an event goes to the trip whose dates include it", () => {
  const trip = (id: string, startDate: string, endDate: string) => ({ id, startDate, endDate }) as Trip;
  const event = variant({ latitude: 53.9, longitude: 27.56, eventDate: "2027-05-10", eventEndDate: null });
  const trips = [trip("april", "2027-04-01", "2027-04-07"), trip("may", "2027-05-08", "2027-05-12"), trip("also-may", "2027-05-10", "2027-05-10")];
  assert.equal(tripForEvent(event, trips, "april"), "may");
  assert.equal(tripForEvent(event, trips, "also-may"), "also-may");
  assert.equal(tripForEvent(event, trips.slice(0, 1), "april"), "april");
  assert.equal(tripForEvent(event, [], null), null);

  // Dates that the person has not picked count from today.
  const later = new Date();
  later.setDate(later.getDate() + 8);
  const soon = variant({ latitude: 53.9, longitude: 27.56, eventDate: later.toISOString().slice(0, 10), eventEndDate: null });
  const automatic = { id: "auto", creationState: { travelDates: { departureDate: "auto +7 days", returnDate: "auto +9 days" } } } as Trip;
  assert.equal(tripForEvent(soon, [trips[0]!, automatic], "april"), "auto");

  // A trip whose route only its organizer may change is passed over.
  const closed = { ...trips[1]!, permissions: { can_edit_route: false } } as Trip;
  assert.equal(tripForEvent(event, [trips[0]!, closed], "april"), "april");
  assert.equal(tripForEvent(event, [closed, trips[2]!], null), "also-may");
});
const wizardDates = { travelDates: { departureDate: "2027-01-03", returnDate: "2027-01-10" } };
useTripsStore.setState({
  trips: [
    { id: "group", creationState: { ...wizardDates, onboardingCompleted: true } },
    { id: "dated", startDate: "2027-01-03", endDate: "2027-01-10", creationState: wizardDates },
  ] as unknown as Trip[],
});
const refusal = (tripId: string) =>
  addCalendarEventToTrip(variant({ latitude: 53.9, longitude: 27.56, eventDate: "2027-05-10", eventEndDate: null }), tripId)
    .then(() => "", (error: Error) => error.message);
const refusals = [await refusal("group"), await refusal("dated")];
test("a trip without dates of its own asks for them instead of refusing the event", () => {
  assert.deepEqual(refusals, ["EVENT_DATE_MISSING", "EVENT_OUTSIDE_TRIP"]);
});

test("dates of events are written in the language of the page", () => {
  const date = (event: AppEvent, locale: "ru" | "en" | "be" | "zh") => formatEventDate(localizeEvent(event, locale), BROWSER_LOCALE_TAGS[locale]);
  for (const event of allEvents) {
    assert.ok(date(event, "ru"), event.id);
    assert.doesNotMatch(date(event, "en"), /[а-яё]/i, event.id);
    assert.doesNotMatch(date(event, "zh"), /[а-яё]/i, event.id);
    assert.doesNotMatch(date(event, "be"), /январ|феврал|март|апрел|июн|июл|август|сентябр|октябр|ноябр|декабр|[ищъ]/i, event.id);
  }
  const range = variant({ dateLabel: "9–12 января", eventDate: "2024-01-09", eventEndDate: "2024-01-12" });
  assert.equal(formatEventDate(range, "en-US"), "January 9–12, 2024");
  assert.equal(formatEventDate(range, "be-BY"), "9–12 студзеня 2024 г.");
  assert.equal(formatEventDate(range, "zh-CN"), "2024年1月9–12日");
  const months = variant({ dateLabel: "31 марта – 21 апреля", eventDate: "2024-03-31", eventEndDate: "2024-04-21" });
  assert.equal(formatEventDate(months, "en-US"), "March 31, 2024 — April 21, 2024");
  assert.equal(formatEventDate(months, "be-BY"), "31 сакавіка 2024 г. — 21 красавіка 2024 г.");
  assert.equal(formatEventDate(months, "zh-CN"), "2024年3月31日 — 2024年4月21日");
  assert.equal(formatEventDate(months, "ru-BY"), "31 марта – 21 апреля");
});
test("a broken date does not break the page", () => {
  for (const locale of ["ru", "en", "be", "zh"]) assert.equal(formatLocaleDate(new Date(""), locale, { month: "long" }), "");
});
test("Belarusian dates do not depend on the browser, Chinese ones keep their order", () => {
  const value = new Date(2024, 4, 8, 9, 5);
  assert.equal(formatLocaleDate(value, "be-BY", { day: "numeric", month: "long" }), "8 мая");
  assert.equal(formatLocaleDate(value, "be", { month: "long" }), "май");
  assert.equal(formatLocaleDate(value, "be", { weekday: "short" }), "ср");
  assert.equal(formatLocaleDate(new Date(2024, 1, 6), "be", { month: "short", day: "2-digit" }), "06 лют.");
  assert.equal(formatLocaleDate(new Date(2024, 1, 6), "be", { day: "2-digit", month: "2-digit", year: "numeric" }), "06.02.2024");
  assert.equal(formatLocaleDate(new Date(2024, 1, 6, 9, 5), "be", { dateStyle: "medium", timeStyle: "short" }), "6 лют. 2024 г., 09:05");
  assert.equal(formatLocaleDate(new Date(2024, 11, 3), "be", { weekday: "long" }), "аўторак");
  assert.equal(formatDisplayDate("2026-05-05", "zh"), "2026年5月5日");
  assert.equal(formatDisplayDate("2026-05-05", "ru"), "5 мая 2026");
  assert.equal(formatDisplayDate("2026-05-05", "be"), "5 мая 2026");
  assert.equal(formatFullTime(value.toISOString(), "zh"), "2024年5月8日 09:05");
});

test("an edited CMS record replaces its source record, an old import does not", () => {
  const edited = variant({ id: "cms-2024-150", title: "Редакционное название", description: "Описание от редактора", sourceYear: 2024, sourceRow: 150, status: "published", verificationStatus: "verified" });
  const merged = curateCalendarEvents([edited]);
  assert.equal(merged.length, 179);
  assert.equal(merged.find((event) => event.sourceIndex === 150)?.title, edited.title);
  assert.equal(merged.find((event) => event.sourceIndex === 150)?.id, base.id);

  const imported = variant({ ...edited, title: "Старое название", description: "Устарело", image: "/old.webp", status: "archived", verificationStatus: "historical" });
  const kept = curateCalendarEvents([imported]).find((event) => event.sourceIndex === 150)!;
  const original = allEvents.find((event) => event.sourceIndex === 150)!;
  assert.equal(kept.description, original.description);
  assert.equal(kept.image, original.image);
});

test("the imported 2024 document adds nothing to the calendar", () => {
  const imported: AppEvent[] = (eventsDocument.events as unknown as AppEvent[]).map((event) => ({ ...event, status: "archived", verificationStatus: "historical" }));
  assert.equal(imported.length, 179);
  for (const event of imported) {
    // An editor who approves an imported row publishes its category.
    assert.equal(event.category, allEvents.find((record) => record.sourceIndex === event.sourceRow)?.category, event.id);
  }
  const merged = curateCalendarEvents(imported);
  assert.equal(merged.length, 179);
  for (const event of merged) {
    const source = allEvents.find((record) => record.id === event.id)!;
    assert.deepEqual({ ...event, image: "" }, { ...source, image: "" }, event.id);
    if (event.eventEndDate) assert.ok(event.eventDate && event.eventEndDate >= event.eventDate, `${event.id} ends before it starts`);
  }
});

const row = (slug: string, status: string, verification: string, extra: Record<string, unknown> = {}) => ({
  id: slug, slug, title: `Event ${slug}`, description: "Text", category: "СОБЫТИЙНЫЙ", status,
  verification_status: verification, image: "/events-all/event-150.jpg", event_date: "2024-10-12",
  longitude: null, latitude: null, ...extra,
});
const rows = [
  row("published", "published", "verified", { source_year: 2024, source_row: 150, link: "javascript:alert(1)" }),
  row("draft", "draft", "verified"),
  row("unknown-status", "scheduled", "verified"),
  row("unchecked", "published", "needs-review"),
  row("legacy", "archived", "historical"),
  row("archived-reviewed", "archived", "verified"),
  row("archived-unchecked", "archived", "needs-review"),
];
test("the public answer holds verified and historical records, no drafts", () => {
  assert.deepEqual(publicEventsFromRows(rows).map((event) => event.id), ["published", "legacy", "archived-reviewed"]);
});
test("missing coordinates stay empty and unsafe links are dropped", () => {
  const event = publicEventsFromRows(rows)[0]!;
  assert.equal(event.latitude, null);
  assert.equal(event.longitude, null);
  assert.equal(event.link, "");
  assert.equal(event.sourceRow, 150);
  assert.equal(event.sourceYear, 2024);
});
test("a catalog photo of the import is given at the address that visitors can open", () => {
  const image = (value: string) => publicEventsFromRows([row("photo", "published", "verified", { image: value })])[0]!.image;
  assert.equal(image("/api/locations/catalog/mir/photo.webp"), "/remote-api/locations/catalog/mir/photo.webp");
  assert.equal(image("/api/cms/media/file/1.webp"), "/api/cms/media/file/1.webp", "media of the CMS stay where they are");
  assert.equal(image("https://example.org/a.jpg"), "https://example.org/a.jpg");
});
test("Alesya reads the same publication state on top of the 179 records", () => {
  const events = alesyaEventsFromRows([
    row("glusha", "published", "verified", { title: "Глушанский хуторок, редакция", description: "Проверенный новый текст", source_year: 2024, source_row: 150 }),
    row("new", "published", "verified", { title: "Фестиваль нового огня", event_date: "2027-08-14", source_year: 2027 }),
    row("secret", "draft", "verified", { title: "Секретный черновик" }),
    row("raw", "published", "needs-review", { title: "Непроверенное событие" }),
  ]);
  assert.equal(events.length, 180);
  assert.equal(events.find((event: AppEvent) => event.sourceIndex === 150)?.description, "Проверенный новый текст");
  assert.ok(!events.some((event) => /Секретный|Непроверенное/.test(event.title)));
  assert.ok(needsAnnualEventKnowledge("Фестиваль нового огня", events));
  assert.equal(findAnnualEventMatches("Фестиваль нового огня", { events })[0]?.event.id, "new");
});
test("Alesya names the year of the known edition", () => {
  const text = buildAnnualEventKnowledgeForAlesya("Глушанский хуторок", { startDate: "2027-10-01", endDate: "2027-10-31" });
  assert.match(text, /2024/);
  assert.doesNotMatch(text, /подтверждённая дата выпуска 2027/);
});
test("Alesya presents an event with a coming date as confirmed", () => {
  const year = new Date().getFullYear() + 1;
  const events = alesyaEventsFromRows([
    row("coming", "published", "verified", { title: "Фестиваль нового огня", event_date: `${year}-07-10` }),
    row("past", "published", "verified", { title: "Праздник старой мельницы", event_date: "2021-07-10" }),
    row("moved", "published", "verified", { title: "Ярмарка трёх рек", event_date: `${year}-08-01`, source_year: 2024 }),
  ]);
  const card = (question: string) => buildAnnualEventKnowledgeForAlesya(question, { events, limit: 1 }).split("\n").at(-1)!;
  const coming = card("Фестиваль нового огня");
  assert.match(coming, new RegExp(`мероприятие с подтверждённой датой \\| подтверждённая дата: ${year}-07-10`));
  assert.doesNotMatch(coming, /2024|справка по выпуску/);
  assert.match(card("Праздник старой мельницы"), /справка по выпуску 2021 года \| подтверждённая дата выпуска 2021: 2021-07-10/);
  assert.doesNotMatch(card("Ярмарка трёх рек"), /2024/);
});
test("Alesya knows the ceremonies of one year and the second records as the calendar does", () => {
  const titles = (question: string, options = {}) => findAnnualEventMatches(question, { limit: 8, ...options }).map(({ event }) => event.sourceIndex);
  assert.deepEqual(titles("Январские музыкальные вечера").filter((index) => index === 2 || index === 13), [2]);
  assert.deepEqual(titles("Музыкальные вечера в Мирском замке").filter((index) => index === 72 || index === 79), [72]);
  const december = titles("Какие события в декабре?");
  assert.ok(december.length > 0 && !december.includes(178), "a ceremony of 2024 is not on in December");
  const inTrip = titles("Какие события во время поездки?", { startDate: "2027-12-17", endDate: "2027-12-20" });
  assert.ok(inTrip.length > 0 && !inTrip.includes(178));
  const byName = buildAnnualEventKnowledgeForAlesya("Белыничи культурная столица");
  assert.match(byName, /событие №178\] [^|]+\| разовое мероприятие, не повторяется; справка по выпуску 2024 года/);

  const year = new Date().getFullYear() + 1;
  const announced = alesyaEventsFromRows([
    row("belynichi", "published", "verified", { title: "Белыничи – культурная столица", event_date: `${year}-12-19`, source_year: 2024, source_row: 178 }),
  ]);
  const events = findAnnualEventMatches("Какие события в декабре?", { limit: 8, events: announced }).map(({ event }) => event.title);
  assert.ok(events.includes("Белыничи – культурная столица"), "a date set by an editor counts");
});
test("a month counts only when it is a word of its own", () => {
  const months = (question: string, options = {}) => new Set(findAnnualEventMatches(question, { limit: 8, ...options })
    .map(({ event }) => Number(event.eventDate?.slice(5, 7))));
  const fairs = ["2024-05-11", "2024-09-14"].map((eventDate) => ({ ...base, id: eventDate, title: "Ярмарка мастеров", eventDate, eventEndDate: undefined }));
  const september = { startDate: "2027-09-10", endDate: "2027-09-14", events: fairs, limit: 1 };
  assert.deepEqual([...months("Какая самая интересная ярмарка?", september)], [9], "the dates of the trip decide");
  assert.deepEqual([...months("Какая ярмарка бывает в мае?", september)], [5], "a named month decides");
  const spring = ["2024-04-11", "2024-07-14"].map((eventDate) => ({ ...base, id: eventDate, title: "Кірмаш майстроў", eventDate, eventEndDate: undefined }));
  assert.deepEqual([...months("Які кірмаш у ліпені для красавіцы?", { events: spring })], [7], "«красавіца» is not April");
  for (const question of ["Какие мероприятия в июле?", "Абсолютно любые мероприятия в июле", "Мероприятия в июле для самых красивых снежинок", "Which events may be interesting in July?", "Які конкурс будзе ў ліпені, што ён мае?"]) {
    assert.ok(months(question).has(7), question);
    assert.ok(![2, 4, 5, 12].some((month) => months(question).has(month)), question);
  }
  for (const [question, month] of [
    ["Мероприятия в мае", 5], ["праздники мая", 5], ["Events in May", 5], ["Які конкурс ідзе ў траўні?", 5],
    ["Фестивали в феврале", 2], ["Які конкурс будзе ў лютым?", 2], ["Мероприятия в декабре", 12], ["Конкурс у снежні", 12],
    ["Концерты в апреле", 4], ["Конкурс у красавіку", 4], ["Концерты в августе", 8], ["Конкурс у жніўні", 8], ["Концерты в сентябре", 9], ["Конкурс у верасні", 9],
  ] as const) {
    assert.ok(months(question).has(month), question);
  }
});
test("a question about a ball reaches the events", () => {
  assert.ok(needsAnnualEventKnowledge("Хотим на бал в замке", []));
  assert.ok(needsAnnualEventKnowledge("Когда проходят балы?", []));
  assert.ok(!needsAnnualEventKnowledge("С какого балкона виден балет?", []));
});

const found = (question: string, startDate: string, endDate: string, extra: AppEvent[] = []) =>
  findAnnualEventMatches(question, { startDate, endDate, events: [...researchedEvents, ...extra] }).map(({ event }) => event);
test("a question about the days of a trip is answered with the events of these days", () => {
  for (const question of [
    "Какие фестивали проходят во время поездки?",
    "Какие мероприятия будут в Беларуси во время нашей поездки? культурные события Беларусь 10–15 июля 2027",
    "What festivals take place during our trip?",
    "Якія фестывалі адбываюцца падчас нашай паездкі?",
    "我们旅行期间有哪些节日活动？",
  ]) {
    const events = found(question, "2027-07-10", "2027-07-15");
    assert.equal(events.length, 5, question);
    assert.ok(events.some((event) => event.title.includes("Славянский базар")), question);
    for (const event of events) {
      assert.ok(event.eventDate! <= "2024-07-15" && (event.eventEndDate || event.eventDate!) >= "2024-07-10", `${question} ${event.title}`);
    }
  }
});
test("other ways to ask about the days of a trip give the events of these days first", () => {
  for (const question of ["Есть ли ярмарки или концерты, пока мы здесь?", "Are there any festivals while we are in Belarus?", "Ці ёсць святы ў гэтыя дні?", "Куда сходить на праздник в Гродно?"]) {
    const [first] = found(question, "2027-07-10", "2027-07-15");
    assert.ok(first && first.eventDate! <= "2024-07-15" && (first.eventEndDate || first.eventDate!) >= "2024-07-10", `${question} ${first?.title}`);
  }
});
test("a month is understood in every language and in every form", () => {
  for (const [question, month] of [
    ["Какие фестивали проходят в мае?", "05"], ["Якія падзеі будуць у маі?", "05"], ["Which festivals are in May?", "05"],
    ["Якія падзеі будуць у жніўні?", "08"], ["七月有什么节日？", "07"], ["11月有什么活动？", "11"], ["十二月有什么活动？", "12"],
  ] as const) {
    const events = found(question, "2027-02-01", "2027-02-05");
    assert.equal(events.length, 5, question);
    for (const event of events) if (event.eventDate) assert.ok(event.eventDate.slice(5, 7) <= month && (event.eventEndDate || event.eventDate).slice(5, 7) >= month, `${question} ${event.title}`);
  }
  for (const question of ["Which festivals may we visit during our trip?", "Какие праздники абсолютно бесплатны во время поездки?"]) {
    assert.match(found(question, "2027-07-10", "2027-07-15")[0]!.eventDate!, /-07-/, question);
  }
});
test("the words of the question order the events of a period", () => {
  assert.match(found("Какие ярмарки будут во время поездки?", "2027-07-10", "2027-07-15")[0]!.title, /ярмарка/);
  for (const event of found("Какие мероприятия будут в сентябре?", "2027-07-10", "2027-07-15")) assert.match(event.eventDate!, /-09-/);
});
test("an event asked for by name is found outside of the trip dates too", () => {
  const events = found("Попадём ли мы на праздник Купалье во время поездки?", "2027-05-01", "2027-05-05");
  assert.match(events[0]!.title, /Купалье/);
  assert.ok(events.slice(1).every((event) => /-0[45]-/.test(event.eventDate!)));
});
test("a trip over New Year meets the events of both years", () => {
  const winter = variant({ id: "winter", title: "Зимняя ярмарка огней", eventDate: "2024-12-30", eventEndDate: "2025-01-02" });
  assert.equal(found("Какие праздники будут во время поездки?", "2027-12-28", "2028-01-03", [winter])[0]?.id, "winter");
  assert.equal(found("Какие праздники будут во время поездки?", "2028-01-01", "2028-01-03", [winter])[0]?.id, "winter");
});

console.log(`Events: ${passed} checks passed`);
