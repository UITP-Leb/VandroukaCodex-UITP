/**
 * Catalog texts in the visitor's language. Names and descriptions are translated
 * in the database; cities, regions, opening hours, seasons and visit durations are
 * stored in Russian and take their labels from the short dictionary next to the locales.
 */
import terms from "@/i18n/catalogTerms.json";

export type CatalogLanguage = "ru" | "be" | "en" | "zh";

type TermField = "city" | "region" | "workingHours" | "bestSeason" | "duration";
type CatalogTextRow = {
  id: string;
  name?: string | null;
  displayName?: string | null;
  nameRu?: string | null;
  nameEn?: string | null;
  nameBe?: string | null;
  nameZh?: string | null;
  names?: Partial<Record<CatalogLanguage, string>> | null;
  description?: string | null;
  descriptions?: Partial<Record<CatalogLanguage, string>> | null;
  city?: string | null;
  region?: string | null;
  workingHours?: string | null;
  bestSeason?: string | null;
  duration?: string | null;
};

export function catalogLanguage(value: string | null | undefined): CatalogLanguage {
  const language = (value ?? "ru").toLowerCase();
  if (language.startsWith("be")) return "be";
  if (language.startsWith("en")) return "en";
  if (language.startsWith("zh")) return "zh";
  return "ru";
}

const normalize = (value: string | null | undefined) => String(value ?? "")
  .normalize("NFKC")
  .toLocaleLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim();

const labels = new Map(
  Object.entries(terms as Record<TermField, Record<string, Partial<Record<CatalogLanguage, string>>>>)
    .flatMap(([field, values]) => Object.entries(values).map(([value, translated]) => [`${field}:${normalize(value)}`, translated] as const)),
);

function termLabel(field: TermField, value: string, locale: string): string {
  // Terms are stored in Russian; a few came in English from a partner file and have a Russian label too.
  return labels.get(`${field}:${normalize(value)}`)?.[catalogLanguage(locale)] || value;
}

export function catalogLocalizedName(place: CatalogTextRow, locale: string): string {
  const lang = catalogLanguage(locale);
  const russian = place.names?.ru || place.nameRu || place.name || "";
  if (lang === "ru") return russian || place.displayName || "";
  const explicit = place.names?.[lang] || (lang === "en" ? place.nameEn : lang === "be" ? place.nameBe : place.nameZh);
  return explicit || russian || place.displayName || "";
}

export function catalogLocalizedDescription(place: CatalogTextRow, locale: string): string {
  const lang = catalogLanguage(locale);
  const russian = place.descriptions?.ru || place.description || "";
  if (lang === "ru") return russian;
  return place.descriptions?.[lang] || russian;
}

export function catalogLocalizedMeta(place: CatalogTextRow, field: TermField, locale: string): string {
  return termLabel(field, place[field]?.trim() || "", locale);
}

/** Location filters keep the canonical Russian value for the backend query. */
export function catalogLocalizedCityLabel(city: string, locale: string): string {
  return termLabel("city", city, locale);
}

function termsMatchingTranslation(field: "city" | "region", query: string, locale: string): string[] {
  const lang = catalogLanguage(locale);
  const needle = normalize(query);
  if (lang === "ru" || needle.length < 2) return [];
  return Object.entries(terms[field] as Record<string, Partial<Record<CatalogLanguage, string>>>)
    .filter(([, translated]) => normalize(translated[lang]).includes(needle))
    .map(([russian]) => russian)
    .slice(0, 20);
}

/** Russian names of the cities whose translated name contains the search text. */
export function citiesMatchingTranslation(query: string, locale: string): string[] {
  return termsMatchingTranslation("city", query, locale);
}

/** The same for the regions. */
export function regionsMatchingTranslation(query: string, locale: string): string[] {
  return termsMatchingTranslation("region", query, locale);
}
