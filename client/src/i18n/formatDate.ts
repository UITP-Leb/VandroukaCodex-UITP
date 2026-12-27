import { BROWSER_LOCALE_TAGS, normalizeAppLocale } from "./locales";
import { BE_MONTHS, BE_MONTHS_OF_DAY, BE_MONTHS_SHORT, BE_WEEKDAYS, BE_WEEKDAYS_SHORT } from "./data/belarusianCalendar";

type DatePart = { type: string; value: string };

/**
 * `Intl.DateTimeFormat#formatToParts` for the interface languages. Chromium has
 * no Belarusian dates and silently writes them in the language of the browser,
 * which also differs from the page rendered on the server. Belarusian dates
 * therefore take the Russian layout and our own names of months and weekdays.
 */
export function localeDateParts(value: Date, locale: string, options?: Intl.DateTimeFormatOptions): DatePart[] {
  // Unlike toLocaleDateString(), formatToParts() throws on a broken date, and the whole page would fall with it.
  if (Number.isNaN(value.getTime())) return [];
  const belarusian = normalizeAppLocale(locale) === "be";
  // format() writes ordinary spaces, formatToParts() leaves narrow ones: the texts must be the same.
  const parts: DatePart[] = new Intl.DateTimeFormat(belarusian ? BROWSER_LOCALE_TAGS.ru : locale, options)
    .formatToParts(value)
    .map((part) => ({ type: part.type, value: part.value.replace(/\u202f/g, " ") }));
  if (!belarusian) return parts;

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
