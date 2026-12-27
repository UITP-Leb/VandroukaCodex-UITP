import { BROWSER_LOCALE_TAGS, normalizeAppLocale } from "./locales";

const BE_MONTHS = ["студзень", "люты", "сакавік", "красавік", "май", "чэрвень", "ліпень", "жнівень", "верасень", "кастрычнік", "лістапад", "снежань"];
const BE_MONTHS_OF_DAY = ["студзеня", "лютага", "сакавіка", "красавіка", "мая", "чэрвеня", "ліпеня", "жніўня", "верасня", "кастрычніка", "лістапада", "снежня"];
const BE_MONTHS_SHORT = ["студз.", "лют.", "сак.", "крас.", "май", "чэрв.", "ліп.", "жн.", "вер.", "кастр.", "ліст.", "снеж."];
const BE_WEEKDAYS = ["нядзеля", "панядзелак", "аўторак", "серада", "чацвер", "пятніца", "субота"];
const BE_WEEKDAYS_SHORT = ["нд", "пн", "аў", "ср", "чц", "пт", "сб"];

type DatePart = { type: string; value: string };

/**
 * `Intl.DateTimeFormat#formatToParts` for the interface languages. Chromium has
 * no Belarusian dates and silently writes them in the language of the browser,
 * which also differs from the page rendered on the server. Belarusian dates
 * therefore take the Russian layout and our own names of months and weekdays.
 */
export function localeDateParts(value: Date, locale: string, options?: Intl.DateTimeFormatOptions): DatePart[] {
  if (normalizeAppLocale(locale) !== "be") return new Intl.DateTimeFormat(locale, options).formatToParts(value);

  const parts: DatePart[] = new Intl.DateTimeFormat(BROWSER_LOCALE_TAGS.ru, options).formatToParts(value);
  const withDay = parts.some((part) => part.type === "day");
  const shortMonth = options?.month === "short" || options?.dateStyle === "medium";
  const month = value.getMonth();
  return parts.map((part) => {
    if (part.type === "month" && !/^\d+$/.test(part.value)) {
      const names = withDay && (!shortMonth || month === 4) ? BE_MONTHS_OF_DAY : shortMonth ? BE_MONTHS_SHORT : BE_MONTHS;
      return { type: part.type, value: names[month]! };
    }
    if (part.type === "weekday") {
      return { type: part.type, value: (options?.weekday === "short" ? BE_WEEKDAYS_SHORT : BE_WEEKDAYS)[value.getDay()]! };
    }
    return part;
  });
}

export function formatLocaleDate(value: Date, locale: string, options?: Intl.DateTimeFormatOptions): string {
  return localeDateParts(value, locale, options).map((part) => part.value).join("");
}
