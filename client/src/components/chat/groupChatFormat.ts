/** How the group chat writes dates, replies and Alesya's answers. */
import { format, isToday, isYesterday } from "date-fns";
import { be, enUS, ru, zhCN } from "date-fns/locale";
import { datePattern, normalizeAppLocale } from "../../lib/dateUtils";

const DATE_FNS_LOCALES = { ru, en: enUS, be, zh: zhCN } as const;

export function formatMessageDay(value: string, locale: string, today: string, yesterday: string) {
  const date = new Date(value);
  if (isToday(date)) return today;
  if (isYesterday(date)) return yesterday;
  return format(date, datePattern("d MMMM", locale), { locale: DATE_FNS_LOCALES[normalizeAppLocale(locale)] });
}

export function formatMessageTime(value: string) {
  return format(new Date(value), "HH:mm");
}

export function formatFullTime(value: string, locale: string) {
  return format(new Date(value), datePattern("d MMMM yyyy, HH:mm", locale), { locale: DATE_FNS_LOCALES[normalizeAppLocale(locale)] });
}

export function formatReplyPreview(text: string, maxLength = 100): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/^#+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxLength) return plain;
  return `${plain.slice(0, maxLength).trim()}…`;
}

/** Splits a message into plain text, web addresses and "@name"; an address may hold an "@" of its own. */
export function splitMessageText(text: string): { type: "text" | "link" | "mention"; text: string }[] {
  const parts: { type: "text" | "link" | "mention"; text: string }[] = [];
  const add = (type: "text" | "link" | "mention", value: string) => {
    if (value) parts.push({ type, text: value });
  };
  for (const [index, piece] of text.split(/(https?:\/\/[^\s<>"«»]+)/giu).entries()) {
    if (index % 2 === 0) {
      for (const word of piece.split(/(@[\p{L}\p{N}_-]+)/gu)) add(word.startsWith("@") ? "mention" : "text", word);
      continue;
    }
    // The sentence around the address keeps its own marks: "(https://a.by/x)." links "https://a.by/x".
    let address = piece.replace(/[.,;:!?…'*]+$/u, "");
    while (address.endsWith(")") && address.split(")").length > address.split("(").length) {
      address = address.slice(0, -1).replace(/[.,;:!?…'*]+$/u, "");
    }
    add(/^https?:\/\/./i.test(address) ? "link" : "text", address);
    add("text", piece.slice(address.length));
  }
  return parts;
}

/** Alesya's answer without the list of sources; null means there is nothing to show. */
export function alesyaAnswerText(text: string): string | null {
  const withoutSources = text.replace(/\n*(?:---\s*)?\n*\*\*(?:Источники|Sources):\*\*[\s\S]*$/i, "").trim();
  return /^QA deterministic OpenRouter response$/i.test(withoutSources) ? null : withoutSources;
}
