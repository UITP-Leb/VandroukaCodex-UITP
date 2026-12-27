/**
 * Places for a wish written in free words ("Хочу увидеть зоопарк и поесть драников").
 * Every meaningful word is looked up on its own, whatever its ending is; a place
 * that answers more words, or answers them in its name, comes first.
 */

/** Words that people put around a wish and that say nothing about a place. */
const FILLER_WORDS = new Set((
  "и в во на не но а с со у к ко о об от до из за по при про для или как что чтобы где когда это этот там тут мы я нам мне все всё "
  + "очень хочу хочется хотим хотел хотела хотели хотелось бы увидеть посмотреть посетить побывать поехать сходить съездить погулять "
  + "попробовать поесть покушать найти узнать показать можно нужно надо есть быть было будет еще ещё много побольше немного самый самые "
  + "место места мест интересные интересное красивые красивое поездка поездку отдохнуть отдых беларусь беларуси "
  + "і ў ды або каб мне нам хачу хочацца хочам убачыць паглядзець паглядзіць наведаць пабываць паспрабаваць паесці з'есці знайсці яшчэ вельмі "
  + "цікавыя цікавае прыгожыя месцы паездка адпачыць "
  + "the a an and or of to in on at for with from by we i us me my our want would like see visit try eat go find some any more very "
  + "nice beautiful interesting place places trip travel belarus "
  + "我 我们 想 想要 希望 看 看看 去 吃 参观 游览 和 与 的 在 一些 白俄罗斯 地方"
).split(" "));

const MAX_WORDS = 8;
const isHan = (word: string) => /\p{Script=Han}/u.test(word);

const ENDINGS = /(?:ами|ями|ого|его|ому|ему|ыми|ими|ах|ях|ов|ев|ей|ой|ий|ый|ая|яя|ое|ее|ые|ие|ую|юю|ам|ям|ом|ем|ых|их|es|s|[аяоеуюыиіьй])$/u;

/** The part of a word that stays the same in its other forms, as a PostgreSQL pattern. */
function wordPattern(word: string): string {
  if (isHan(word)) return word;
  const ending = ENDINGS.exec(word)?.[0] ?? "";
  // A short word loses one letter at most: "музеи" is "музе", "Мире" is "мир".
  const length = word.length - ending.length >= 4 ? word.length - ending.length : word.length > 3 && ending ? word.length - 1 : word.length;
  const stem = word.slice(0, length)
    // "замок" and "замки", "церковь" and "церкви".
    .replace(/([бвгджзклмнпрстфхцчшщ])[ое]?к$/u, "$1[ое]?к")
    .replace(/([бгджзклмнпрстфхцчшщ])о?в$/u, "$1о?в")
    .replace(/е(?![^[]*\])/gu, "[её]");
  return `\\m${stem}`;
}

export function wishWordPatterns(wish: string): string[] {
  const words = [...new Intl.Segmenter("ru", { granularity: "word" }).segment(wish.toLowerCase())]
    .filter((part) => part.isWordLike)
    .map((part) => part.segment.replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, ""))
    .filter((word) => word.length >= (isHan(word) ? 2 : 3) && !FILLER_WORDS.has(word));
  return [...new Set(words.map(wordPattern))].slice(0, MAX_WORDS);
}

/** Zero for a place that answers no word; `parameter` is the placeholder of the patterns. */
export function wishScoreSql(parameter: string): string {
  const name = "concat_ws(' ', lc.name, lc.name_ru, lc.name_en, lc.name_be, lc.name_zh, lc.city, array_to_string(lc.aliases, ' '))";
  const text = "concat_ws(' ', lc.description, lc.description_en, lc.description_be, lc.description_zh, lc.region)";
  return `(SELECT COALESCE(SUM(CASE WHEN ${name} ~* word THEN 3 WHEN ${text} ~* word THEN 1 ELSE 0 END), 0) FROM unnest(${parameter}::text[]) AS word)`;
}
