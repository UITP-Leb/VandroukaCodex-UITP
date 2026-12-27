import type { AlesyaLanguage } from "@/lib/alesyaLocalization";

/** What the traveller reads instead of "this is not in our catalog". */
const COVERAGE_FALLBACK: Record<AlesyaLanguage, string> = {
  ru: "Не удалось подтвердить такую информацию.",
  be: "Не ўдалося пацвердзіць такую інфармацыю.",
  en: "I couldn't verify that information.",
  zh: "未能确认该信息。",
};

// Only whole words count: «интернет» does not say "no", and «база отдыха» is a holiday centre.
const ABSENT_RE = /(?<!\p{L})(?:нет|няма)(?!\p{L})|(?<!\p{L})не\s+(?:найден|нашл|содерж|знойдзен)|(?<!\p{L})(?:отсутств|адсутніча)/iu;
const OWN_SOURCE_RE = /(?<!\p{L})(?:каталог|справочн\p{L}+\s+баз|баз\p{L}*\s+(?:данных|знаний|даных|дадзеных|ведаў)|(?:наш(?:а|ей|у|ай)|мо(?:я|ей|ю)|ма(?:я|ёй|ю)|сво(?:я|ей|ю)|сва(?:я|ёй|ю))\s+(?:\p{L}+\s+)?баз(?:а|ы|е|у|ой|ай)(?!\p{L}|\s+(?:отдыха|адпачынку))|(?<!\p{L})[вўу]\s+баз[еы](?!\p{L}|\s+(?:отдыха|адпачынку|[«"„])))/iu;
const ENGLISH_RE = /(?:not\s+(?:in|found\s+in)|isn['’]?t\s+in|doesn['’]?t\s+(?:exist\s+in|contain)|has\s+no|no\s+.{0,40}\s+in)\b.*(?:catalog|database)/iu;
const CHINESE_RE = /(?:目录|数据库).*(?:没有|未找到|不存在)/u;

function exposesCoverage(sentence: string): boolean {
  return (ABSENT_RE.test(sentence) && OWN_SOURCE_RE.test(sentence)) || ENGLISH_RE.test(sentence) || CHINESE_RE.test(sentence);
}

/**
 * The model is told never to speak about its catalog or database. This is the last check: a sentence
 * that still does so is replaced as a whole, every other sentence stays as it was written.
 */
export function hideSourceCoverage(text: string, language: AlesyaLanguage): string {
  return text.replace(/[^.!?。！？\n]+[.!?。！？]*/gu, (sentence) => {
    if (!exposesCoverage(sentence)) return sentence;
    const lead = /^\s*(?:[-*•]\s+)?/u.exec(sentence)?.[0] ?? "";
    return `${lead}${COVERAGE_FALLBACK[language]}`;
  });
}
