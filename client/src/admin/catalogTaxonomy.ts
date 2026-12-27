/** Values an editor can choose for a place. The form offers the same lists. */
export const CATALOG_CATEGORIES = ["culture", "food", "nature", "entertainment"] as const;

export const CATALOG_THEME_TAGS = [
  "sightseeing", "unesco-world-heritage", "unesco-tentative", "unesco-intangible",
  "eco-tourism", "religious-tourism", "ethno-tourism", "military-history",
  "gastronomic-tourism", "active-tourism", "agritourism", "event-tourism", "educational-tourism",
  "business-tourism", "industrial-tourism", "hunting-tourism", "national-park", "nature-reserve", "zakaznik", "ramsar", "biosphere",
] as const;

export const CATALOG_PROTECTED_AREA_TAGS = ["national-park", "nature-reserve", "zakaznik", "ramsar", "biosphere"] as const;

const MAX_PLACE_NAME = 160;
const TAG_LISTS = [
  { key: "themeTags", column: "theme_tags", allowed: CATALOG_THEME_TAGS, max: 20, listName: "Тематические теги" },
  { key: "protectedAreaTags", column: "protected_area_tags", allowed: CATALOG_PROTECTED_AREA_TAGS, max: 10, listName: "Охраняемые территории" },
] as const;

type CatalogChange = {
  category?: string;
  city?: string | null;
  region?: string | null;
  themeTags?: string[];
  protectedAreaTags?: string[];
};

/**
 * The editor always sends the whole card back. Imported places carry service
 * tags and long location texts that nobody can choose by hand, so a value that
 * the place already has is accepted; a new one must follow the rules above.
 * Returns the text for the editor, or null when the change is fine.
 */
export function catalogChangeProblem(change: CatalogChange, stored: Record<string, unknown>): string | null {
  if (change.category !== undefined && change.category !== stored.category
    && !(CATALOG_CATEGORIES as readonly string[]).includes(change.category)) {
    return `Неизвестная категория: ${change.category}`;
  }
  for (const [key, label] of [["city", "Город"], ["region", "Область"]] as const) {
    const value = change[key];
    if (value && value.length > MAX_PLACE_NAME && value !== String(stored[key] ?? "").trim()) {
      return `${label}: не больше ${MAX_PLACE_NAME} символов`;
    }
  }
  for (const list of TAG_LISTS) {
    const tags = change[list.key];
    if (!tags) continue;
    const storedTags = Array.isArray(stored[list.column]) ? (stored[list.column] as unknown[]).map(String) : [];
    const unknown = tags.find((tag) => !(list.allowed as readonly string[]).includes(tag) && !storedTags.includes(tag));
    if (unknown !== undefined) return `${list.listName}: неизвестное значение «${unknown}»`;
    if (tags.length > list.max && tags.length > storedTags.length) return `${list.listName}: не больше ${list.max}`;
  }
  return null;
}
