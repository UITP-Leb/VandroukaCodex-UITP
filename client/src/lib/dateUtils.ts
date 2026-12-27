import { format } from "date-fns";
import { be, enUS, ru, zhCN } from "date-fns/locale";
import {
  normalizeAppLocale,
  type AppLocale,
} from "@/i18n/locales";

export { normalizeAppLocale };
export type SupportedDateLocale = AppLocale;

const DATE_FNS_LOCALES = {
  ru,
  en: enUS,
  be,
  zh: zhCN,
} as const;

export function getDateFnsLocale(locale?: string) {
  return DATE_FNS_LOCALES[normalizeAppLocale(locale)];
}

/** date-fns keeps the order written in the pattern, and Chinese has its own ("2026年5月5日"). */
const ZH_DATE_PATTERNS: Record<string, string> = {
  "d MMMM yyyy": "yyyy年M月d日",
  "d MMMM yyyy, HH:mm": "yyyy年M月d日 HH:mm",
  "d MMM yyyy": "yyyy年M月d日",
  "d MMMM": "M月d日",
  "EEEE, d MMMM": "M月d日 EEEE",
  "LLLL yyyy": "yyyy年M月",
};

export function datePattern(pattern: string, locale?: string): string {
  return (normalizeAppLocale(locale) === "zh" && ZH_DATE_PATTERNS[pattern]) || pattern;
}

export function toDateInputValue(value?: string | Date | null): string {
  if (!value) return "";

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  const trimmed = value.trim();
  const dateOnly = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return dateOnly?.[1] ?? "";
}

/** Trip dates change only together: neither may be left empty, also when both were cleared. */
export function needsBothDates(
  saved: { startDate?: string; endDate?: string },
  start: string,
  end: string,
): boolean {
  const changed = start !== toDateInputValue(saved.startDate) || end !== toDateInputValue(saved.endDate);
  return changed && !(start && end);
}

export function formatDisplayDate(value?: string | null, locale?: string): string | null {
  const dateValue = toDateInputValue(value);
  if (!dateValue) return null;

  const [year, month, day] = dateValue.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return null;

  return format(date, datePattern("d MMMM yyyy", locale), {
    locale: getDateFnsLocale(locale),
  });
}
