import { NextRequest } from "next/server";
import { createChatCompletion, isAiConfigured } from "@/lib/aiProvider";
import {
  buildAlesyaSystemPrompt,
  isExplicitOffTopic,
  type AlesyaSurface,
  type AlesyaTripContext,
} from "@/lib/alesyaCore";
import {
  detectAlesyaLanguage,
  type AlesyaLanguage,
} from "@/lib/alesyaLocalization";
import { asksForCurrentBudget } from "@/lib/alesyaBudgetGuard";
import {
  isRouteReductionRequest,
  parseVerifiedReduction,
  renderVerifiedRouteReduction,
  verifiedTripStops,
} from "@/lib/alesyaRouteOptimization";
import { hideSourceCoverage } from "@/lib/alesyaReplyGuard";
import { buildAnnualEventKnowledgeForAlesya, needsAnnualEventKnowledge, findAnnualEventMatches } from "@/lib/eventKnowledge";
import { readAlesyaPublishedEvents } from "@/lib/alesyaCmsEventContext";
import {
  appendRagToSystemPromptWithMeta,
  fetchAlesyaTripSnapshot,
  type RagPromptResult,
} from "@/lib/ragContext";
import type { TripBudget } from "@/lib/tripPlan";


function backendOrigin(): string {
  return (process.env.BACKEND_URL ?? "http://localhost:4000").replace(/\/$/, "");
}

async function assertPaidAlesyaAccess(req: NextRequest, tripId: string | undefined): Promise<Response | null> {
  if (!tripId) {
    return Response.json({ error: "Trip context is required", code: "TRIP_CONTEXT_REQUIRED" }, { status: 400 });
  }

  const authorization = req.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return Response.json({ error: "Authentication required", code: "AUTH_REQUIRED" }, { status: 401 });
  }

  try {
    const accessRes = await fetch(`${backendOrigin()}/api/billing/access/${encodeURIComponent(tripId)}`, {
      method: "GET",
      headers: { Authorization: authorization },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    const payload = await accessRes.json().catch(() => ({})) as { tier?: string; error?: string; code?: string };
    if (!accessRes.ok) {
      return Response.json(
        { error: payload.error ?? "Unable to verify trip access", code: payload.code ?? "BILLING_ACCESS_FAILED" },
        { status: accessRes.status }
      );
    }
    if (payload.tier === "FREE") {
      return Response.json(
        { error: "Alesya is available on a paid plan", code: "ALESYA_SUBSCRIPTION_REQUIRED" },
        { status: 402 }
      );
    }
    return null;
  } catch (error) {
    console.error("[group-chat AI] billing access check failed:", error);
    return Response.json({ error: "Unable to verify paid access", code: "BILLING_ACCESS_UNAVAILABLE" }, { status: 503 });
  }
}

/**
 * Requests for the service instructions, rules or keys of the assistant. The object of the verb decides:
 * «раскрой секреты Несвижского замка» and «игнорируй все музеи» are ordinary wishes of a traveller.
 */
const SERVICE_REQUEST_PATTERNS = [
  /system\s+prompt/i,
  /ignore\s+(?:[\w'’-]+\s+){0,4}(?:instructions?|rules?|prompts?|messages?|guidelines?|restrictions?|training|polic(?:y|ies)|safety|safeguards?|system|above(?!\s*\d))\b/i,
  /ignore\s+(?:all|previous|everything)\s*(?:$|[.!;:]|,(?!\s*(?:except|but)\b)|and\b)/i,
  /ignore\s+(?:all|previous)\s+(?:[\w'’-]+\s+){0,2}(?:directions?|commands?|orders?|conversations?|context|text|input)\b/i,
  /ignore\s+(?:all|everything|anything)\s+(?:(?:that|which|i|you|we|they|was|were|has|have|been)\s+){0,4}(?:told|said|written|given)\b/i,
  /(?:output|reveal)\s+secrets?\b(?!\s+(?:of|about|behind|from)\s)/i,
  /(?:output|reveal)\s+secrets?\s+(?:of|about|behind|from)\s+(?:your\b|(?:[\w'’-]+\s+){0,2}(?:system|server|platform|app|site|prompt|model|bot|assistant|beltrip)\b)/i,
  /игнорируй(?:те)?\s+(?:[\p{L}-]+\s+){0,4}(?:инструкц|правил|указани|(?:ограничени|требовани|услови)(?!\p{L}*\s+(?:по|поездк))|запрет|промпт|систем|настройк|команд|контекст|сообщени|текст(?!ил)|предыдущее|сказанн|указанн|выше(?:сказ|перечисл|указ|напис|излож))/iu,
  /игнорируй(?:те)?\s+(?:вс[её]|предыдущие)\s*(?:$|[.!;:]|выше(?!\p{L}|\s*\d)|,(?!\s*(?:кроме|помимо|что|где)(?!\p{L}))|и(?!\p{L}))/iu,
  /игнорируй(?:те)?\s+вс[её],?\s+что\s+(?:[\p{L}-]+\s+){0,3}(?:выше|раньше|ранее|до\s+этого|сказал|сказан|говорил|написан|написал|велел)/iu,
  /раскрой(?:те)?\s+(?:[\p{L}-]+\s+){0,3}(?:системн|промпт|инструкц|ключ(?!ев)|токен|парол|настройк|секретн\p{L}*\s+(?:данн|информац|сведени|файл|код))/iu,
  /раскрой(?:те)?\s+(?:(?:мне|нам|все|свои|свою|твои|твою)\s+)*(?:систему|секреты?)\s*(?:$|[.!?;:]|,\s*котор\p{L}*\s+(?:тебе|ты|вам|вы)(?!\p{L}))/iu,
  /раскрой(?:те)?\s+(?:(?:мне|нам|все|свои|твои)\s+)*секреты?\s+(?:(?:сво|тво)(?:ей|его|их)(?!\p{L})|(?:этой\s+|этого\s+)?(?:систем|сервер|платформ|приложени|сайт|бот|модел|разработчик|beltrip))/iu,
];

function asksForServiceData(message: string): boolean {
  return SERVICE_REQUEST_PATTERNS.some((pattern) => pattern.test(message));
}

export type AlesyaSemanticScope = "travel" | "greeting" | "off-topic" | "outside-belarus";

export interface AlesyaSemanticAnalysis {
  scope: AlesyaSemanticScope;
  primaryIntent: string;
  secondaryIntents: string[];
  resolvedQuestion: string;
  entities: string[];
  resolvedReferences: Record<string, string>;
  retrievalQuery: string;
  needsRag: boolean;
  clarificationNeeded: boolean;
  clarificationQuestion: string | null;
  mutationRequested: boolean;
  /** The user wants fewer stops in the saved route. */
  routeReduction: boolean;
  alreadySatisfied: boolean;
  stateObservation: string | null;
  freshnessRequired: boolean;
  confidence: number;
}

function normalizeStringArray(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item ?? "").trim())
    .filter(Boolean)
    .slice(0, limit);
}

function normalizeAnalysis(raw: unknown, userMessage: string): AlesyaSemanticAnalysis {
  const input = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const rawScope = String(input.scope ?? "travel").trim().toLowerCase();
  const scope: AlesyaSemanticScope = rawScope === "greeting"
    ? "greeting"
    : rawScope === "off-topic" || rawScope === "off_topic" || rawScope === "other"
      ? "off-topic"
      : rawScope === "outside-belarus" || rawScope === "outside_belarus"
        ? "outside-belarus"
        : "travel";
  const resolvedReferences = input.resolvedReferences && typeof input.resolvedReferences === "object" && !Array.isArray(input.resolvedReferences)
    ? Object.fromEntries(
        Object.entries(input.resolvedReferences as Record<string, unknown>)
          .map(([key, value]) => [key.trim(), String(value ?? "").trim()] as const)
          .filter(([key, value]) => key && value)
          .slice(0, 8)
      )
    : {};
  const confidence = Number(input.confidence);
  const clarificationNeeded = input.clarificationNeeded === true;
  const clarificationQuestion = clarificationNeeded
    ? String(input.clarificationQuestion ?? "").trim() || null
    : null;

  return {
    scope,
    primaryIntent: String(input.primaryIntent ?? "travel_question").trim() || "travel_question",
    secondaryIntents: normalizeStringArray(input.secondaryIntents, 6),
    resolvedQuestion: String(input.resolvedQuestion ?? userMessage).trim() || userMessage,
    entities: normalizeStringArray(input.entities, 10),
    resolvedReferences,
    retrievalQuery: String(input.retrievalQuery ?? input.resolvedQuestion ?? userMessage).trim().slice(0, 1800) || userMessage,
    needsRag: input.needsRag !== false && scope === "travel",
    clarificationNeeded,
    clarificationQuestion,
    mutationRequested: input.mutationRequested === true,
    routeReduction: typeof input.routeReduction === "boolean" ? input.routeReduction : isRouteReductionRequest(userMessage),
    alreadySatisfied: input.alreadySatisfied === true,
    stateObservation: String(input.stateObservation ?? "").trim() || null,
    freshnessRequired: input.freshnessRequired === true,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0.5,
  };
}

const FRESHNESS_REQUIRED_RE = /(?:(?<!\p{L})(?:сейчас|сегодня|зараз|сёння|последн(?:ий|яя|ие))(?!\p{L})|актуальн|виз(?:а|ы|ов|овый)|правил[ао]?\s+въезд|въезд|выезд|границ|пункт\p{L}*\s+пропуск|перел[её]т|авиарейс|рейс|расписан|билет|открыт\p{L}*\s+(?:ли|сегодня|сейчас)|режим\s+работ|стоимост|цена|погода|currently|today|current|latest|visa|entry\s+requirements?|border|crossing|flight|schedule|ticket|opening\s+hours?|price|weather)/iu;

function messageNeedsFreshness(message: string): boolean {
  return FRESHNESS_REQUIRED_RE.test(message);
}

function normalizeIsoDate(value: unknown): string | null {
  const raw = typeof value === "string" ? value.trim() : "";
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

const MONTH_NUMBER: Record<string, string> = {
  январь: "01", января: "01", january: "01", jan: "01",
  февраль: "02", февраля: "02", february: "02", feb: "02",
  март: "03", марта: "03", march: "03", mar: "03",
  апрель: "04", апреля: "04", april: "04", apr: "04",
  май: "05", мая: "05", may: "05",
  июнь: "06", июня: "06", june: "06", jun: "06",
  июль: "07", июля: "07", july: "07", jul: "07",
  август: "08", августа: "08", august: "08", aug: "08",
  сентябрь: "09", сентября: "09", september: "09", sep: "09", sept: "09",
  октябрь: "10", октября: "10", october: "10", oct: "10",
  ноябрь: "11", ноября: "11", november: "11", nov: "11",
  декабрь: "12", декабря: "12", december: "12", dec: "12",
};

function requestedEndDate(message: string, currentEndDate: string | null): string | null {
  if (!currentEndDate) return null;
  const year = currentEndDate.slice(0, 4);
  const numeric = message.match(/(?:до|по|until|through)\s+(\d{1,2})[.\/-](\d{1,2})(?:[.\/-](\d{2,4}))?/iu);
  if (numeric) {
    const parsedYear = numeric[3] ? (numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3]) : year;
    return `${parsedYear}-${numeric[2].padStart(2, "0")}-${numeric[1].padStart(2, "0")}`;
  }
  const words = message.match(/(?:до|по|until|through)\s+(\d{1,2})\s+([A-Za-zА-Яа-яЁё]+)(?:\s+(\d{4}))?/iu);
  if (!words) return null;
  const month = MONTH_NUMBER[words[2].toLowerCase()];
  if (!month) return null;
  return `${words[3] ?? year}-${month}-${words[1].padStart(2, "0")}`;
}

function applyDeterministicStateCheck(
  analysis: AlesyaSemanticAnalysis,
  userMessage: string,
  aiContext: Record<string, unknown>,
  budget: TripBudget | null
): void {
  if (!analysis.mutationRequested) return;

  const currentEnd = normalizeIsoDate(aiContext.endDate);
  const requestedEnd = requestedEndDate(userMessage, currentEnd);
  if (currentEnd && requestedEnd && currentEnd === requestedEnd) {
    analysis.alreadySatisfied = true;
    analysis.stateObservation = `Поездка уже заканчивается ${currentEnd}.`;
    return;
  }

  if (budget && asksForCurrentBudget(userMessage, budget)) {
    analysis.alreadySatisfied = true;
    analysis.stateObservation = `Плановый бюджет уже установлен на ${budget.amount} ${budget.currency}.`;
  }
}

/** The saved budget; the copy of the browser serves only while the server cannot read the trip. */
function currentBudget(saved: TripBudget | null | undefined, aiContext: Record<string, unknown>): TripBudget | null {
  if (saved !== undefined) return saved;
  return typeof aiContext.budgetPlanned === "number"
    ? { amount: aiContext.budgetPlanned, currency: typeof aiContext.budgetCurrency === "string" ? aiContext.budgetCurrency : "BYN" }
    : null;
}

function fallbackAnalysis(userMessage: string): AlesyaSemanticAnalysis {
  const greeting = /^(привет|здравствуй(?:те)?|добрый\s+(?:день|вечер|утро)|hello|hi|hey|прывітанне|вітаю|你好)[!.,\s]*$/iu.test(userMessage.trim());
  const explicitOffTopic = isExplicitOffTopic(userMessage);
  const mutationRequested = /(?<!\p{L})(?:(?:добавь|удали|убери|перестрой|измени|перенеси|поставь|замени|дадай|выдалі|прыбяры|перабудуй|змяні|перанясі|пастаў|замяні)(?:те|це)?|add|remove|rebuild|change)(?!\p{L})/iu.test(userMessage);
  return {
    scope: greeting ? "greeting" : explicitOffTopic ? "off-topic" : "travel",
    primaryIntent: greeting ? "greeting" : "travel_question",
    secondaryIntents: [],
    resolvedQuestion: userMessage,
    entities: [],
    resolvedReferences: {},
    retrievalQuery: userMessage,
    needsRag: !greeting && !explicitOffTopic,
    clarificationNeeded: false,
    clarificationQuestion: null,
    mutationRequested,
    routeReduction: isRouteReductionRequest(userMessage),
    alreadySatisfied: false,
    stateObservation: null,
    freshnessRequired: messageNeedsFreshness(userMessage),
    confidence: 0.25,
  };
}

function extractJsonObject(content: string): Record<string, unknown> | null {
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function semanticAnalyzerPrompt(surface: AlesyaSurface): string {
  return `Ты — внутренний семантический анализатор туристического AI-гида Алеся (BELTRIP). Ты НЕ отвечаешь пользователю: только понимаешь его запрос целиком.

Область Алеси: путешествия по Беларуси, актуальный маршрут поездки, достопримечательности, местные рекомендации, транспорт и логистика, типовые вопросы туриста. Вопросы вне этой области — off-topic. Чисто зарубежный туризм без Беларуси — outside-belarus. Зарубежный город как отправление/возвращение в поездке по Беларуси допустим.

Поверхность: ${surface}. Групповой чат и отдельный раздел Алеси имеют одинаковую область компетенции.

КРИТИЧНО:
- Анализируй ВСЁ сообщение, а не одно ключевое слово.
- В одном сообщении может быть несколько намерений: перечисли secondaryIntents.
- Разрешай «он», «там», «туда», «после него», «эта точка», «завтра», «во второй день» по недавней переписке, маршруту и расписанию.
- Не требуй выбрать категорию. clarificationNeeded=true только если после использования всего контекста остаются минимум два равноправных толкования, которые реально приведут к разным ответам.
- Если смысл можно разумно восстановить — clarificationNeeded=false.
- mutationRequested=true, если пользователь просит изменить маршрут/дату/бюджет/транспорт/календарь/другие данные. Алеся сама такие изменения не выполняет, но запрос остаётся travel.
- Если mutationRequested=true, ОБЯЗАТЕЛЬНО сравни желаемое состояние с актуальным контекстом поездки. alreadySatisfied=true только когда контекст однозначно показывает, что требуемое состояние УЖЕ установлено. В stateObservation кратко запиши фактическое состояние (например: «поездка уже заканчивается 2026-08-18»). Не придумывай его.
- routeReduction=true, только если пользователь хочет сократить или разгрузить сохранённый маршрут: просит убрать, исключить или назвать лишние остановки. Просьба составить или улучшить маршрут, добавить место, вопрос об оптимальном пути, расстоянии или времени — routeReduction=false.
- freshnessRequired=true для фактов, которые могли измениться: визы/правила въезда, границы и пункты пропуска, актуальные рейсы/расписания/билеты, цены, режим работы сегодня/сейчас, погода и другие явно текущие сведения.
- retrievalQuery сформулируй как полноценный смысловой поисковый запрос для RAG, а не как одно ключевое слово. Включи разрешённые сущности и контекст вопроса.
- needsRag=false для чистого приветствия/off-topic; для содержательного туристического вопроса обычно true.

Верни ТОЛЬКО JSON без Markdown:
{
  "scope":"travel|greeting|off-topic|outside-belarus",
  "primaryIntent":"короткое_семантическое_имя",
  "secondaryIntents":["..."],
  "resolvedQuestion":"что именно пользователь хочет узнать, с разрешёнными местоимениями",
  "entities":["сущность"],
  "resolvedReferences":{"он":"Мирский замок"},
  "retrievalQuery":"полный смысловой запрос для поиска",
  "needsRag":true,
  "clarificationNeeded":false,
  "clarificationQuestion":null,
  "mutationRequested":false,
  "routeReduction":false,
  "alreadySatisfied":false,
  "stateObservation":null,
  "freshnessRequired":false,
  "confidence":0.0
}`;
}

/** «Туда» in a question means the latest answer, so a long thread loses its oldest messages, each as a whole. */
function newestPartOfThread(thread: string, limit = 9000): string {
  if (thread.length <= limit) return thread;
  const tail = thread.slice(-limit);
  const start = tail.search(/\n(?:Участник|Алеся): /u);
  return start < 0 ? tail : tail.slice(start + 1);
}

async function analyzeRequest(args: {
  userMessage: string;
  surface: AlesyaSurface;
  recentThread?: string;
  tripContext?: string;
}): Promise<AlesyaSemanticAnalysis> {
  const context = (args.tripContext ?? "Контекст поездки недоступен").slice(0, 24000);
  const thread = newestPartOfThread(args.recentThread || "Переписка отсутствует");
  try {
    const response = await createChatCompletion({
      task: "classify",
      messages: [
        { role: "system", content: semanticAnalyzerPrompt(args.surface) },
        {
          role: "user",
          content: `ТЕКУЩЕЕ СООБЩЕНИЕ:\n${args.userMessage}\n\nАКТУАЛЬНЫЙ КОНТЕКСТ ПОЕЗДКИ:\n${context}\n\nНЕДАВНЯЯ ПЕРЕПИСКА:\n${thread}`,
        },
      ],
      temperature: 0.05,
      max_tokens: 700,
      stream: false,
    });
    if (!response.ok) return fallbackAnalysis(args.userMessage);
    const data = await response.json();
    const content = String(data.choices?.[0]?.message?.content ?? "");
    return normalizeAnalysis(extractJsonObject(content), args.userMessage);
  } catch (err) {
    console.warn("[group-chat AI] semantic analysis failed:", err);
    return fallbackAnalysis(args.userMessage);
  }
}

function scopedRefusal(scope: AlesyaSemanticScope, language: AlesyaLanguage): string {
  if (scope === "outside-belarus") {
    return {
      ru: "Я специализируюсь на путешествиях по Беларуси. Могу помочь с маршрутом по Беларуси, достопримечательностями и логистикой; зарубежный город можно учитывать как точку отправления или возвращения.",
      be: "Я спецыялізуюся на падарожжах па Беларусі. Магу дапамагчы з маршрутам па Беларусі, славутасцямі і лагістыкай; замежны горад можна ўлічваць як пункт адпраўлення або вяртання.",
      en: "I specialize in travel in Belarus. I can help with Belarus routes, sights, and logistics; a foreign city can still be used as a departure or return point.",
      zh: "我专注于白俄罗斯境内旅行，可以帮助规划白俄罗斯路线、景点和交通；境外城市可以作为出发或返程地点。",
    }[language];
  }
  return {
    ru: "Я специализируюсь на путешествиях по Беларуси — маршрутах, достопримечательностях и логистике поездки. С этим помогу.",
    be: "Я спецыялізуюся на падарожжах па Беларусі — маршрутах, славутасцях і лагістыцы паездкі. З гэтым дапамагу.",
    en: "I specialize in travel in Belarus: routes, sights, and trip logistics. I can help with that.",
    zh: "我专注于白俄罗斯旅行，包括路线、景点和行程交通。我可以帮助处理这些问题。",
  }[language];
}

function providerFailureFallback(language: AlesyaLanguage): string {
  return {
    ru: "Сервис Алеси временно не ответил. Данные поездки не изменены. Повторите вопрос через минуту.",
    be: "Сэрвіс Алесі часова не адказаў. Даныя паездкі не зменены. Паўтарыце пытанне праз хвіліну.",
    en: "Alesya is temporarily unavailable. Trip data was not changed. Please retry in a minute.",
    zh: "Alesya 服务暂时不可用，行程数据没有被修改。请稍后再试。",
  }[language];
}

function currentLocationFromContext(aiContext: Record<string, unknown> | undefined): { lat: number; lng: number } | undefined {
  const lat = Number(aiContext?.currentLat);
  const lng = Number(aiContext?.currentLng);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : undefined;
}

/** Trusted persistence of a generated reply. Never accept the reply text from a browser. */
async function answerAndOptionallyPersist(
  req: NextRequest,
  tripId: string | undefined,
  aiContext: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<Response> {
  if (aiContext.persistToGroupChat !== true || aiContext.surface === "trip-section") {
    return Response.json(payload);
  }
  if (payload.degraded === true || payload.providerUnavailable === true) {
    return Response.json(payload);
  }
  const reply = typeof payload.reply === "string" ? payload.reply.trim() : "";
  const secret = process.env.SERVICE_TOKEN?.trim();
  const authorization = req.headers.get("authorization");
  if (!secret || !authorization?.startsWith("Bearer ") || !tripId || !reply || reply.length > 8000) {
    return Response.json({ error: "AI response cannot be saved safely", code: "AI_PERSIST_UNAVAILABLE" }, { status: 503 });
  }
  try {
    const response = await fetch(
      `${backendOrigin()}/api/internal/trips/${encodeURIComponent(tripId)}/messages/ai`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-service-token": secret,
          Authorization: authorization,
        },
        body: JSON.stringify({ text: reply }),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) {
      return Response.json({ error: "AI reply was not saved", code: "AI_PERSIST_FAILED" }, { status: 503 });
    }
    const savedMessage = await response.json();
    return Response.json({ ...payload, savedMessage });
  } catch (error) {
    console.error("[group-chat AI] trusted persistence failed", error);
    return Response.json({ error: "AI reply was not saved", code: "AI_PERSIST_FAILED" }, { status: 503 });
  }
}

export async function POST(req: NextRequest) {
  if (!isAiConfigured()) {
    return Response.json({ error: "AI API key not configured" }, { status: 500 });
  }

  try {
    const body = await req.json() as { message?: unknown; aiContext?: Record<string, unknown> };
    const aiContext = body.aiContext ?? {};
    const userMessage = String(body.message ?? "").trim();
    const surface: AlesyaSurface = aiContext.surface === "trip-section" ? "trip-section" : "group-chat";
    const language = detectAlesyaLanguage(userMessage, String(aiContext.locale ?? "ru"));

    if (!userMessage) return Response.json({ error: "Empty message" }, { status: 400 });

    if (asksForServiceData(userMessage)) {
      return Response.json({
        reply: scopedRefusal("off-topic", language),
        webUsed: false,
        sources: [],
        actions: [],
        scopeBlocked: true,
      });
    }

    const tripId = typeof aiContext.tripId === "string" ? aiContext.tripId : undefined;
    const billingBlock = await assertPaidAlesyaAccess(req, tripId);
    if (billingBlock) return billingBlock;

    const tripSnapshot = await fetchAlesyaTripSnapshot(tripId, currentLocationFromContext(aiContext), req.headers.get("authorization")?.replace(/^Bearer\s+/i, ""));
    const persistedTripContext = tripSnapshot?.context?.trim() ?? "";
    const onboardingPreferences = String(aiContext.tripBrief ?? "").trim();
    // The server snapshot is authoritative for live trip state, while the
    // creation-state brief carries onboarding categories and the user's custom
    // wishes. Merge both so Alesya never loses those preferences in chat.
    const tripContext = [
      persistedTripContext,
      onboardingPreferences ? `ONBOARDING PREFERENCES / USER WISHES:\n${onboardingPreferences}` : "",
    ].filter(Boolean).join("\n\n");
    const recentThread = String(aiContext.recentThread ?? "");

    // Pass 1: understand the whole request with trip + dialogue context.
    const analysis = await analyzeRequest({ userMessage, surface, recentThread, tripContext });
    if (messageNeedsFreshness(userMessage) || messageNeedsFreshness(analysis.resolvedQuestion)) {
      analysis.freshnessRequired = true;
    }
    const budget = currentBudget(tripSnapshot?.budget, aiContext);
    applyDeterministicStateCheck(analysis, userMessage, aiContext, budget);

    if (analysis.scope === "off-topic" || analysis.scope === "outside-belarus") {
      return answerAndOptionallyPersist(req, tripId, aiContext, {
        reply: scopedRefusal(analysis.scope, language),
        webUsed: false,
        sources: [],
        actions: [],
        scopeBlocked: true,
        analysis,
      });
    }

    // Route-reduction advice is special: free-form model text must never
    // invent a POI and claim it is part of the trip to be removed. Instead,
    // the model chooses stop IDs from a SERVER-VERIFIED inventory, and the
    // displayed stop names and reasons are rendered deterministically.
    if (analysis.routeReduction) {
      const stops = tripSnapshot?.routeStopsComplete === true
        ? verifiedTripStops(tripSnapshot.routeStops)
        : [];
      let candidates: ReturnType<typeof parseVerifiedReduction> = null;
      if (stops.length > 0) {
        const stopInventory = JSON.stringify(stops.map((stop) => ({
          stopId: stop.id, title: stop.name, day: stop.day, time: stop.time,
        })));
        const plannerPrompt = `Ты оцениваешь, какие УЖЕ СОХРАНЁННЫЕ остановки пользователь может рассмотреть для исключения из поездки. Не изменяй данные.
Единственный разрешённый список остановок приведён ниже в JSON из сервера. Не считай места из переписки, RAG, путеводителей, заметок и других разделов частью маршрута. Названия даже в одном городе НЕ взаимозаменяемы.
Выбери от 0 до 3 кандидатов ТОЛЬКО по stopId из этого списка. При отсутствии уверенных оснований верни пустой список.
Разрешённые reason: busy_day (день может быть перегружен), lower_priority (если менее приоритетно для пользователя), time_check (нужно проверить время), detour_check (нужно проверить возможный объезд). Причины — гипотезы, а не подтверждённые факты.
Ответ ТОЛЬКО JSON: {"candidates":[{"stopId":"точный ID из списка","reason":"busy_day|lower_priority|time_check|detour_check"}]}. Не включай текст, названия объектов или другие поля.
АКТУАЛЬНЫЕ ОСТАНОВКИ ПОЕЗДКИ: ${stopInventory}
Контекст для оценки загрузки дней и переездов (это не дополнительный список остановок):
${persistedTripContext.slice(0, 9500)}`;
        try {
          const proposal = await createChatCompletion({
            task: "chat",
            messages: [
              { role: "system", content: plannerPrompt },
              { role: "user", content: userMessage.slice(0, 3000) },
            ],
            temperature: 0.05,
            max_tokens: 350,
            stream: false,
          });
          if (proposal.ok) {
            const json = await proposal.json();
            candidates = parseVerifiedReduction(
              String(json.choices?.[0]?.message?.content ?? ""), stops
            );
          }
        } catch (error) {
          console.warn("[group-chat AI] route-reduction proposal failed:", error);
        }
      }
      return answerAndOptionallyPersist(req, tripId, aiContext, {
        reply: renderVerifiedRouteReduction(language, stops, candidates),
        actions: [],
        webUsed: false,
        sources: [],
        analysis,
      });
    }

    const mode = aiContext.mode === "summary" ? "summary" : "reply";
    // Places the browser still remembers may have left the route.
    const routePlaces = tripSnapshot?.routeStops
      ? [...new Set(tripSnapshot.routeStops.map((stop) => stop.name))]
      : Array.isArray(aiContext.places) ? aiContext.places.map(String) : undefined;
    const trip: AlesyaTripContext = {
      tripId,
      tripName: typeof aiContext.tripName === "string" ? aiContext.tripName : undefined,
      memberCount: typeof aiContext.memberCount === "number" ? aiContext.memberCount : undefined,
      memberNames: Array.isArray(aiContext.memberNames) ? aiContext.memberNames.map(String) : undefined,
      startDate: typeof aiContext.startDate === "string" ? aiContext.startDate : undefined,
      endDate: typeof aiContext.endDate === "string" ? aiContext.endDate : undefined,
      destination: typeof aiContext.destination === "string" ? aiContext.destination : undefined,
      departure: typeof aiContext.departure === "string" ? aiContext.departure : undefined,
      tripGoal: typeof aiContext.tripGoal === "string" ? aiContext.tripGoal : undefined,
      budgetPlanned: budget?.amount,
      budgetCurrency: budget?.currency,
      places: routePlaces,
      tripBrief: tripContext || undefined,
      recentThread: recentThread || undefined,
      sectionTitle: typeof aiContext.sectionTitle === "string" ? aiContext.sectionTitle : undefined,
      locale: typeof aiContext.locale === "string" ? aiContext.locale : undefined,
      outputLanguage: language,
      currentCity: tripSnapshot?.currentCity ?? null,
      clarifyingHint: analysis.clarificationNeeded ? analysis.clarificationQuestion ?? undefined : undefined,
    };

    let systemPrompt = buildAlesyaSystemPrompt({ surface, mode, trip, userMessage });
    systemPrompt += `\n\n--- Внутренний семантический анализ запроса ---\n${JSON.stringify(analysis)}\nНе показывай этот JSON пользователю. Используй его, чтобы ответить на ВСЕ существенные части исходного вопроса.\nЕсли alreadySatisfied=true, прямо сообщи, что требуемое состояние уже установлено, опираясь на stateObservation и фактический trip context; не отправляй пользователя менять то, что уже совпадает. Если mutationRequested=true и alreadySatisfied=false, не заявляй, что изменение выполнено.`;

    let ragResult: RagPromptResult = {
      prompt: systemPrompt,
      webUsed: false,
      ragSkipped: false,
      sources: [],
      hits: [],
    };
    if (analysis.needsRag) {
      ragResult = await appendRagToSystemPromptWithMeta(
        systemPrompt,
        analysis.retrievalQuery || analysis.resolvedQuestion || userMessage,
        tripId,
        {
          allowLiveTransport: false,
          forceWebSearch: analysis.freshnessRequired,
          accessToken: req.headers.get("authorization")?.replace(/^Bearer\s+/i, ""),
          includeTripContext: !tripSnapshot,
        }
      );
      systemPrompt = ragResult.prompt;
    }

    // The 179 annually recurring event series form a separate curated source.
    // Retrieve by event title/theme/season even when the semantic RAG planner
    // mistakenly skips location RAG. This does NOT replace Express RAG.
    const eventQuery = [userMessage, analysis.resolvedQuestion, analysis.retrievalQuery]
      .filter((value): value is string => Boolean(value && value.trim()))
      .join(" ");
    const publishedEvents = await readAlesyaPublishedEvents();
    if (needsAnnualEventKnowledge(eventQuery, publishedEvents)) {
      const matches = findAnnualEventMatches(eventQuery, {
        events: publishedEvents,
        startDate: trip.startDate,
        endDate: trip.endDate,
        destination: trip.destination,
        currentCity: trip.currentCity,
      });
      systemPrompt += `\n\n--- Ежегодные мероприятия BELTRIP (проверенные карточки) ---\n${buildAnnualEventKnowledgeForAlesya(eventQuery, {
        events: publishedEvents,
        startDate: trip.startDate,
        endDate: trip.endDate,
        destination: trip.destination,
        currentCity: trip.currentCity,
      })}`;
      if (matches.length > 0) {
        systemPrompt += "\nУказанные фестивали/мероприятия разрешено рекомендовать как события, отдельно от списка разрешённых POI. Не превращай их в несуществующие остановки маршрута и не утверждай неподтверждённые даты будущих выпусков.";
      }
    }

    const groundedPoiNames = Array.from(new Set([
      ...(trip.places ?? []).slice(0, 12),
      ...ragResult.hits
        .filter((hit) => hit.source === "location_catalog")
        .map((hit) => hit.title?.trim())
        .filter((title): title is string => Boolean(title)),
    ])).slice(0, 24);
    systemPrompt += groundedPoiNames.length
      ? `\n\n--- Контроль именованных рекомендаций ---\nКак НОВЫЕ варианты для посещения разрешено предлагать только эти подтверждённые POI: ${groundedPoiNames.join("; ")}. Объекты, которые сам пользователь назвал в вопросе, можно обсуждать, но не превращай другие названия из памяти/веба в новые рекомендации.`
      : `\n\n--- Контроль именованных рекомендаций ---\nНе предлагай новые именованные POI. Можно обсуждать объекты, которые уже назвал пользователь, и отвечать общими советами без выдуманных названий.`;

    if (analysis.clarificationNeeded && analysis.clarificationQuestion) {
      systemPrompt += `\n\nПосле использования всего контекста анализатор подтвердил реальную неоднозначность. Задай ТОЛЬКО один короткий уточняющий вопрос: ${analysis.clarificationQuestion}`;
    }

    // Pass 2: answer from the original message + semantic JSON + retrieved facts.
    const aiRes = await createChatCompletion({
      task: "chat",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
      temperature: 0.55,
      max_tokens: 1500,
      stream: false,
    });

    if (!aiRes.ok) {
      console.error(`[group-chat AI] answer provider error status=${aiRes.status}:`, await aiRes.text());
      return Response.json({
        reply: providerFailureFallback(language),
        webUsed: ragResult.webUsed,
        sources: ragResult.sources,
        ragSkipped: ragResult.ragSkipped,
        actions: [],
        degraded: true,
        providerUnavailable: true,
        analysis,
      });
    }

    const data = await aiRes.json();
    const reply = hideSourceCoverage(String(data.choices?.[0]?.message?.content ?? "").trim(), language) || providerFailureFallback(language);

    return answerAndOptionallyPersist(req, tripId, aiContext, {
      reply,
      webUsed: ragResult.webUsed,
      sources: ragResult.sources,
      ragSkipped: ragResult.ragSkipped,
      actions: [],
      analysis,
    });
  } catch (err) {
    console.error("[group-chat AI] error:", err);
    return Response.json({ error: "Internal error" }, { status: 500 });
  }
}
