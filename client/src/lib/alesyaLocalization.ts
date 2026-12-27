export type AlesyaLanguage = "ru" | "be" | "en" | "zh";

// A name in quotes keeps its own language: a Russian question about «Берагіня» stays Russian.
const QUOTED_RE = /«[^»]*»|„[^“”"]*[“”"]|“[^”]*”|"[^"]*"/g;
const CYRILLIC_WORD_RE = /\p{Script=Cyrillic}[\p{Script=Cyrillic}'’ʼ-]*/gu;
/** Words that carry a sentence and exist in one of the two languages only. */
const BELARUSIAN_WORD_RE = /^(?:ў|і|па|пра|як|што|дзе|калі|колькі|хто|каб|ці|або|але|якая|якое|які|якія|якой|гэта|гэты|ёсць|можна|трэба|будзе|яшчэ|хачу|вітаю|прывітан.*|дзякуй|беларусі|.*ць|.*жы)$/u;
const RUSSIAN_WORD_RE = /^(?:и|о|из|от|про|как|что|где|когда|куда|сколько|кто|чтобы|или|какая|какое|какой|какие|это|этот|есть|можно|нужно|надо|будет|ещё|еще|только|хочу|хотим|спасибо|.*ть)$/u;
const BELARUSIAN_LETTER_RE = /[ўі]/u;
const RUSSIAN_LETTER_RE = /[ищъ]/u;
const CHINESE_RE = /[\u3400-\u9fff]/;
const LATIN_WORD_RE = /[A-Za-z][A-Za-z'’-]*/g;
const ENGLISH_SENTENCE_WORD_RE = /^(?:what|where|when|how|why|which|who|is|are|do|does|can|could|should|i|we|you|me|us|my|our|the|a|an|to|from|in|on|at|for|of|and|with|near|about|please|want|need)$/i;
const ENGLISH_SIGNAL_RE = /\b(i|im|i\'m|we|you|what|where|when|how|why|should|want|need|can|could|fly|flight|travel|trip|from|to|in|belarus|poland|minsk|brest|route|visit|hotel|museum|castle)\b/i;

/** Counts the words of each language. A capital letter inside a sentence marks a name, which proves nothing. */
function cyrillicSigns(words: string[]) {
  const signs = { be: 0, ru: 0, beSentence: 0, ruSentence: 0 };
  words.forEach((word, index) => {
    const lower = word.toLowerCase();
    const name = index > 0 && word !== lower;
    if (BELARUSIAN_WORD_RE.test(lower)) { signs.be++; signs.beSentence++; }
    else if (RUSSIAN_WORD_RE.test(lower)) { signs.ru++; signs.ruSentence++; }
    else if (!name && BELARUSIAN_LETTER_RE.test(lower)) signs.be++;
    else if (!name && RUSSIAN_LETTER_RE.test(lower)) signs.ru++;
  });
  return signs;
}

export function detectAlesyaLanguage(message: string, locale?: string): AlesyaLanguage {
  const normalizedLocale = (locale ?? "").toLowerCase();
  const unquoted = message.replace(QUOTED_RE, " ").trim();
  const text = /\p{L}/u.test(unquoted) ? unquoted : message.trim();

  // The language of the current message wins over the interface locale.
  // This is important for foreign travelers using an RU interface.
  if (CHINESE_RE.test(text)) return "zh";
  const latinWords = text.match(LATIN_WORD_RE) ?? [];
  const cyrillicWords = text.match(CYRILLIC_WORD_RE) ?? [];
  if (cyrillicWords.length) {
    const signs = cyrillicSigns(cyrillicWords);
    const englishSentence = signs.beSentence + signs.ruSentence === 0 && (
      latinWords.filter((word) => ENGLISH_SENTENCE_WORD_RE.test(word)).length >= 2
      || (normalizedLocale.startsWith("en") && latinWords.length >= cyrillicWords.length));
    if (englishSentence) return "en";
    if (normalizedLocale.startsWith("be")) return "be";
    return signs.be > signs.ru && (signs.beSentence > 0 || signs.be > 1) ? "be" : "ru";
  }

  if (latinWords.length >= 3 || ENGLISH_SIGNAL_RE.test(text)) return "en";

  // Very short/neutral messages ("OK", "Mir") inherit the UI locale.
  if (normalizedLocale.startsWith("zh")) return "zh";
  if (normalizedLocale.startsWith("be")) return "be";
  if (normalizedLocale.startsWith("ru")) return "ru";
  if (normalizedLocale.startsWith("en")) return "en";
  return "en";
}

export function alesyaLanguageName(language: AlesyaLanguage): string {
  switch (language) {
    case "be":
      return "Belarusian";
    case "en":
      return "English";
    case "zh":
      return "Chinese";
    case "ru":
    default:
      return "Russian";
  }
}

export function localizeAlesyaLabel(
  key: "hotelSource" | "liveSearch" | "openSearch" | "budgetWarning" | "routeEstimate",
  language: AlesyaLanguage
): string {
  const labels: Record<AlesyaLanguage, Record<typeof key, string>> = {
    ru: {
      hotelSource: "Живой поиск",
      liveSearch: "Актуально из веба",
      openSearch: "Открыть поиск",
      budgetWarning: "Бюджетный риск",
      routeEstimate: "Оценка, проверьте детали",
    },
    be: {
      hotelSource: "Жывы пошук",
      liveSearch: "Актуальна з інтэрнэту",
      openSearch: "Адкрыць пошук",
      budgetWarning: "Рызыка для бюджэту",
      routeEstimate: "Ацэнка, праверце падрабязнасці",
    },
    en: {
      hotelSource: "Live search",
      liveSearch: "Fresh web result",
      openSearch: "Open search",
      budgetWarning: "Budget risk",
      routeEstimate: "Estimate, verify details",
    },
    zh: {
      hotelSource: "实时搜索",
      liveSearch: "最新网络结果",
      openSearch: "打开搜索",
      budgetWarning: "预算风险",
      routeEstimate: "估算值，请核实详情",
    },
  };
  return labels[language][key];
}

export function localizedAlesyaUnavailable(language: AlesyaLanguage): string {
  return {
    ru: "Извините, сервис временно недоступен. Попробуйте ещё раз.",
    be: "Прабачце, сэрвіс часова недаступны. Паспрабуйце яшчэ раз.",
    en: "Sorry, the service is temporarily unavailable. Please try again.",
    zh: "抱歉，服务暂时不可用。请稍后重试。",
  }[language];
}

/** Localized refusal for disallowed requests (without changing the scope decision). */
export function localizedAlesyaScopeReply(
  type: "off-topic" | "outside-belarus", language: AlesyaLanguage,
): string {
  const messages = {
    ru: { "off-topic": "Я — Алеся, гид BELTRIP. Помогу с маршрутами, местами и поездками по Беларуси.", "outside-belarus": "Я помогаю планировать поездки по Беларуси. Могу предложить маршрут и достопримечательности нашей страны." },
    be: { "off-topic": "Я — Алеся, гід BELTRIP. Дапамагу з маршрутамі, месцамі і паездкамі па Беларусі.", "outside-belarus": "Я дапамагаю планаваць паездкі па Беларусі. Магу прапанаваць маршрут і славутасці нашай краіны." },
    en: { "off-topic": "I'm Alesya, BELTRIP's travel guide. I can help with routes, places and trips in Belarus.", "outside-belarus": "I help plan trips in Belarus. I can suggest routes and attractions within the country." },
    zh: { "off-topic": "我是 BELTRIP 旅行向导阿列霞，可以帮助您规划白俄罗斯的路线、景点和行程。", "outside-belarus": "我专门帮助规划白俄罗斯境内的旅行，可以推荐当地路线和景点。" },
  } as const;
  return messages[language][type];
}
