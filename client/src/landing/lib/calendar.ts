import type { AppEvent } from "../data/eventsData";
import { formatLocaleDate, localeDateParts } from "@/i18n/formatDate";
import { normalizeAppLocale } from "@/i18n/locales";

export type CalendarDay = {
  index: number;
  year: number;
  month: number;
  date: number;
  isWeekend: boolean;
  value: Date;
};

export function localCalendarDate(value = new Date()) {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate(), 12, 0, 0, 0);
}

/**
 * Payload serializes day-only values as ISO timestamps. Reading the YYYY-MM-DD
 * part avoids an accidental previous/next-day shift in browsers with another
 * timezone.
 */
export function parseCalendarDate(value: string | null | undefined) {
  if (!value) return null;
  const datePart = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (datePart) {
    const year = Number(datePart[1]);
    const month = Number(datePart[2]) - 1;
    const date = Number(datePart[3]);
    const parsed = new Date(year, month, date, 12, 0, 0, 0);
    if (
      parsed.getFullYear() === year &&
      parsed.getMonth() === month &&
      parsed.getDate() === date
    ) {
      return parsed;
    }
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : localCalendarDate(parsed);
}

export function buildCalendarYear(year: number): CalendarDay[] {
  const days: CalendarDay[] = [];
  for (let month = 0; month < 12; month += 1) {
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    for (let date = 1; date <= daysInMonth; date += 1) {
      const value = new Date(year, month, date, 12, 0, 0, 0);
      const weekday = value.getDay();
      days.push({
        index: days.length,
        year,
        month,
        date,
        isWeekend: weekday === 0 || weekday === 6,
        value,
      });
    }
  }
  return days;
}

/** The wheel also holds the following year, so that in December January is one step away. */
export function buildCalendarDays(year: number): CalendarDay[] {
  return [...buildCalendarYear(year), ...buildCalendarYear(year + 1)]
    .map((day, index) => ({ ...day, index }));
}

/** First day of the coming month with this number: a month that is over this year means the next one. */
export function upcomingMonthIndex(days: CalendarDay[], month: number, today: Date): number {
  const passed = days[0]?.year === today.getFullYear() && month < today.getMonth();
  const year = (days[0]?.year ?? today.getFullYear()) + (passed ? 1 : 0);
  return days.findIndex((day) => day.year === year && day.month === month);
}

export function calendarDayIndex(days: CalendarDay[], date: Date) {
  const index = days.findIndex(
    (day) =>
      day.year === date.getFullYear() &&
      day.month === date.getMonth() &&
      day.date === date.getDate(),
  );
  return index >= 0 ? index : 0;
}

export function eventMonthAndYear(event: AppEvent) {
  const start = parseCalendarDate(event.eventDate);
  if (start) return { month: start.getMonth(), year: start.getFullYear(), dated: true };
  return {
    month: Math.min(11, Math.max(0, Number(event.monthIndex ?? 0))),
    year: null,
    dated: false,
  };
}

const MONTH_OF_DAY = "(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)";
/** "6 января", "9–12 января", "31 марта – 21 апреля", also with a year. */
const PLAIN_DATE_LABEL = new RegExp(
  `^\\d{1,2}(?:(?:\\s+${MONTH_OF_DAY}(?:\\s+\\d{4})?)?\\s*[–—-]\\s*\\d{1,2})?\\s+${MONTH_OF_DAY}(?:\\s+\\d{4})?$`,
);

export function formatEventDate(
  event: Pick<AppEvent, "dateLabel" | "eventDate" | "eventEndDate">,
  localeTag: string,
) {
  // Preserve the original Russian editorial label. For other languages prefer
  // an explicitly translated date note (e.g. "edition unconfirmed") over
  // reducing it to a misleading calendar date.
  const locale = normalizeAppLocale(localeTag);
  if (locale === "ru" && event.dateLabel?.trim()) return event.dateLabel.trim();
  if (locale !== "ru" && event.dateLabel?.trim()) {
    const note = event.dateLabel.trim();
    // Human-reviewed editorial notes are not the same as a plain ISO date.
    if (!PLAIN_DATE_LABEL.test(note)) {
      // Editorial qualifications take precedence even when a date is present;
      // they may say "date inferred" or "end date unconfirmed".
      return note;
    }
  }

  const start = parseCalendarDate(event.eventDate);
  const end = parseCalendarDate(event.eventEndDate);
  if (!start) return event.dateLabel?.trim() || "";

  const full = { day: "numeric", month: "long", year: "numeric" } as const;
  if (!end || start.getTime() === end.getTime()) return formatLocaleDate(start, localeTag, full);
  if (start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()) {
    // Every language keeps its own order of day, month and year: only the day becomes a range.
    return localeDateParts(end, localeTag, full)
      .map((part) => part.type === "day" ? `${start.getDate()}–${end.getDate()}` : part.value)
      .join("");
  }
  return `${formatLocaleDate(start, localeTag, full)} — ${formatLocaleDate(end, localeTag, full)}`;
}
