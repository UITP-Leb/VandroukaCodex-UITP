import { isAllowedPhotoLicense } from "./contracts.js";
import type { PhotoCandidate } from "./photoCandidates.js";
import { CATALOG_PHOTO_MAX_WIDTH } from "./photos.js";

/** `й`, `ё` and `ў` lose their marks, so a word is written in one way on both sides of a comparison. */
function words(value: string | null | undefined): string[] {
  return String(value ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean);
}

/** The kind of a place, a saint, an epoch: many places share these words, so they do not tell one from another. */
const COMMON = words(`
  национальный республиканский государственный белорусский международный мемориальный исторический культурный ландшафтный
  биосферный радиационный экологический этнографический художественный народный музейный дворцовый парковый горнолыжный
  геодезический промышленный выставочный астрономический парк заказник заповедник музей комплекс ансамбль центр пункт дуга дуги площадка праздник
  традиция обряд тур экскурсия экотропа тропа озеро болото шлюз канал улица площадь остров
  церковь костёл собор храм монастырь санктуарий мечеть синагога святой святая святого святых пресвятой свято спасо
  спасская преображенская преображение успенский успение рождество богородица божья божия матерь господень дева мария троица троицкий
  софийский никольская никитская михаил иоанн креститель анна покровский воскресенский
  замок дворец усадьба поместье резиденция крепость башня памятник монумент мемориал руины гора горы старый новый большой малый
  великая отечественная война победа
  national state republican park museum church cathedral monastery castle palace estate fortress tower memorial monument
  complex reserve biosphere nature lake lakes canal square saint st holy transfiguration sophia old new great arc
`);
const COUNTRY = words("Беларусь Белоруссия Республики Беларусі Belarus");
/** The Belovezhskaya Pushcha, the Augustow Canal and the Struve Arc go on in other countries. */
const ABROAD = words("Польша Литва Латвия Украина Россия Poland Polska Lithuania Latvia Ukraine Russia");
/** Words before the subject of a title that say nothing about it. */
const LEAD = new Set(words("вид виды на в фото фотография панорама file img dsc photo view views of the in at a panorama aerial"));
const LATIN: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

/** Two forms of one word: «Брестская» and «Брестской», «Полоцк» and «Полоцке». */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  let common = 0;
  while (common < a.length && a[common] === b[common]) common += 1;
  return common >= Math.max(4, Math.min(a.length, b.length) - 2);
}

const has = (list: Iterable<string>, word: string) => [...list].some((item) => sameWord(item, word));

/**
 * Whether the title names this very place. A photo of another church, park or museum must not pass because
 * the two names share a word; a doubtful title is left for a person.
 */
export function photoTitleNamesPlace(place: { name: string; city: string | null; aliases: string[] | null }, title: string | null): boolean {
  const shown = words(title?.replace(/\.[a-z]{3,4}$/i, "")).filter((word) => !/^\d+$/.test(word));
  if (shown.some((word) => has(ABROAD, word))) return false;
  const cityNames = words(place.city).filter((word) => word.length >= 3);
  const city = [...cityNames, ...cityNames.map((word) => [...word].map((letter) => LATIN[letter] ?? letter).join(""))];
  const ofCity = (word: string) => has(city, word) || city.some((name) => {
    const stem = name.replace(/[аеиоуыьяюэaeiouy]+$/, "");
    return stem.length >= 3 && word.startsWith(stem) && /^[сц]к|^sk/.test(word.slice(stem.length));
  });
  const located = shown.some((word) => ofCity(word) || has(COUNTRY, word));
  const labels = [place.name, ...(place.aliases ?? [])]
    .map((label) => words(label).filter((word) => word.length >= 3 && !has(COUNTRY, word)));

  // The photo must be of the place itself, not of something kept in it: «Портрет …, Художественный музей».
  const subject = shown.find((word) => !LEAD.has(word) && !has(COUNTRY, word));
  if (!subject || !(ofCity(subject) || has(COMMON, subject) || labels.some((label) => has(label, subject)))) return false;

  return labels.some((label) => {
    const own = label.filter((word) => !has(COMMON, word) && !ofCity(word));
    if (!own.length && label.every(ofCity)) return false;
    const telling = label.filter((word) => own.includes(word) || ofCity(word));
    // The telling words are enough when there are two of them, otherwise the whole name must be there.
    const required = own.length && telling.length >= 2 ? telling : label;
    if (!required.length || !required.every((word) => has(shown, word))) return false;
    // One word alone may name a village or a machine as well.
    return (own.length > 0 && required.length >= 2) || located;
  });
}

/** Strict enough to approve a photo without a person: known rights, a stored size that passes the release gate, the right place. */
export function isConfidentPhotoCandidate(
  place: { name: string; city: string | null; aliases: string[] | null },
  candidate: PhotoCandidate,
): boolean {
  if (candidate.provider !== "wikimedia" || !candidate.rightsVerified || !candidate.licenseCode || !candidate.attribution) return false;
  if (!isAllowedPhotoLicense(candidate.licenseCode)) return false;
  // The stored copy is made narrower, and a wide panorama becomes low.
  const width = Math.min(candidate.width ?? 0, CATALOG_PHOTO_MAX_WIDTH);
  const height = candidate.width ? (candidate.height ?? 0) * width / candidate.width : 0;
  if (width < 1400 || height < 700) return false;
  return candidate.score >= 5.3 && photoTitleNamesPlace(place, candidate.title);
}
