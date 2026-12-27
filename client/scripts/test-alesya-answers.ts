/** What Alesya and the trip summary say about a trip, and what the model is given for an answer. */
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { NextRequest } from "next/server";
import type { TFunction } from "i18next";
import type { Trip } from "../src/types/trip";
import type { AlesyaTripSnapshot } from "../src/lib/ragContext";

// The marker package refuses to load outside of the Next server build, the CMS needs a database.
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "server-only" || specifier === "@payload-config"
      ? { url: "data:text/javascript,export default {}", format: "module", shortCircuit: true }
      : next(specifier, context),
});
Object.assign(globalThis, { require: createRequire(new URL("../src/i18n/messages.ts", import.meta.url)) });
Object.assign(process.env, { SERVICE_TOKEN: "alesya-answers-token", BACKEND_URL: "http://backend.test" });
delete process.env.DATABASE_URL;
delete process.env.OPENROUTER_API_KEY;

const { asksForCurrentBudget, buildAlesyaBudgetPromptBlock } = await import("../src/lib/alesyaBudgetGuard");
const { buildDialogueAiContext } = await import("../src/lib/alesyaDialogue");
const { isRouteReductionRequest } = await import("../src/lib/alesyaRouteOptimization");
const { tripBudget } = await import("../src/lib/tripPlan");
const { buildTripSummaryCardModel } = await import("../src/lib/tripSummarySystemMessage");
const { DEFAULT_TRIP_CREATION_STATE } = await import("../src/types/tripCreationState");
const { default: i18n } = await import("../src/i18n/config");
const { POST } = await import("../src/app/api/ai/group-chat/route");

// ── Only a plain request to take stops out is one ──
for (const text of [
  "Сократи маршрут", "Убери лишние точки из маршрута", "Что можно убрать из поездки, чтобы не спешить?", "Разгрузите второй день",
  "Какие остановки исключить?", "Удали Мир из маршрута", "Скараці маршрут", "Прыбяры лішнія прыпынкі", "Shorten our route",
  "Which stops should we drop? Drop a stop on day 2", "Remove one place from the trip", "精简路线", "删除一个站点",
]) assert.equal(isRouteReductionRequest(text), true, text);
for (const text of [
  "Составь оптимальный маршрут на 3 дня по замкам", "Какой оптимальный маршрут из Минска в Гродно?",
  "Какие исключительно красивые места есть рядом с Миром?", "Насколько Мирский замок удалён от нашего маршрута?",
  "Улучши маршрут: добавь ещё один замок", "Не удалось найти место для парковки, где встать?",
  "Хватит ли дня на Несвиж или это лишний переезд?", "What is the optimal route to Brest?", "优化路线",
]) assert.equal(isRouteReductionRequest(text), false, text);

// ── The budget of a trip is the current one, the amount of the wizard is not ──
const wizard = {
  ...DEFAULT_TRIP_CREATION_STATE,
  routePlanning: {
    ...DEFAULT_TRIP_CREATION_STATE.routePlanning,
    routeInitialized: true,
    selectedRouteStops: ["Мирский замок", "Несвиж", "Брестская крепость", "Каменецкая вежа", "Гродно"].map((name, index) => ({ placeId: `place-${index}`, name })),
  },
  selectedTripGoal: "castles",
  selectedTripGoals: ["castles", "nature", "gastro"],
  budgetAmount: 3500,
};
const trip = (values: Partial<Trip> = {}) => ({
  id: "trip", name: "Замки", description: "", note: "", route: null, routePoints: [], groupMessages: [], members: [],
  participantIds: [], bookings: [], tasks: [], liveLocations: [], totalBudget: 900, currency: "EUR", creationState: wizard, ...values,
}) as unknown as Trip;
const quickGroup = trip({ totalBudget: 0, currency: "BYN", creationState: { ...DEFAULT_TRIP_CREATION_STATE, tripType: "friends", onboardingCompleted: true } });

assert.deepEqual(tripBudget(trip()), { amount: 900, currency: "EUR" });
assert.equal(tripBudget(quickGroup), null);
assert.equal(tripBudget(trip({ totalBudget: 0, creationState: { ...wizard, budgetMode: "no-limit" } })), null);
assert.deepEqual(tripBudget(trip({ totalBudget: 0, creationState: { ...wizard, budgetAmount: 0 } })), { amount: 0, currency: "EUR" });
assert.match(buildAlesyaBudgetPromptBlock(quickGroup), /no limit is set/);
assert.doesNotMatch(buildAlesyaBudgetPromptBlock(quickGroup), /Бюджет 0 BYN|3500|Оценка выше/);

const usd = { amount: 500, currency: "USD" };
for (const text of ["поставь бюджет 500", "Измени бюджет на 500 USD", "set the budget to $500", "budget 500 dollars", "бюджет 500$"]) {
  assert.equal(asksForCurrentBudget(text, usd), true, text);
}
for (const text of ["поставь бюджет 500 BYN", "бюджет 500 бел. руб.", "бюджет 500 рублей", "set the budget to €500", "бюджет 600 USD", "500 USD"]) {
  assert.equal(asksForCurrentBudget(text, usd), false, text);
}
assert.equal(asksForCurrentBudget("бюджет 500 рублей", { amount: 500, currency: "BYN" }), true);
assert.equal(asksForCurrentBudget("бюджет 500 рублей", { amount: 500, currency: "RUB" }), true);
for (const text of ["пастаў бюджэт 500 долараў", "把预算设为500美元"]) assert.equal(asksForCurrentBudget(text, usd), true, text);
for (const text of ["пастаў бюджэт 500 еўра", "把预算设为500欧元", "预算500元", "бюджет 500 злотых"]) assert.equal(asksForCurrentBudget(text, usd), false, text);

// ── The summary card ──
const root = i18n.getFixedT("ru") as TFunction;
const t = ((key: string, options?: object) => root(`tripWorkspace.chat.tripSummary.${key}`, options as never)) as unknown as TFunction;
const card = (value: Trip, current?: Parameters<typeof buildTripSummaryCardModel>[4]) =>
  Object.fromEntries(buildTripSummaryCardModel(value, t, root, "ru", current).rows.map((row) => [row.id, row.value]));

const planned = card(trip());
assert.equal(planned.goal, "По замкам, Природа и релакс, Гастро-тур");
assert.equal(planned.budget, "~900 EUR");
assert.equal(planned.route, "Мирский замок → Несвиж → Брестская крепость и ещё 2");
assert.match(root("tripWorkspace.chat.tripSummary.routeMore", { lng: "zh", route: "A", count: 2 }), /还有 2 个$/, "two more, not two in all");
const doubled = trip({
  route: { destination: "Замки", points: [{ name: "Замок Мир" }, { name: "Несвижский дворец" }, { name: "Брест" }, { name: "Вежа" }, { name: "Гродна" }] } as unknown as Trip["route"],
});
assert.match(card(doubled).route, / и ещё 2$/, "two lists of the same stops are not added up");
const saved = [{ id: "place-4", name: "Гродно" }, { name: "Дом друзей" }, { id: "place-4", name: "Гродно" }];
assert.equal(card(doubled, { stops: saved, budget: { amount: 250, currency: "EUR" } }).route, "Гродно → Дом друзей");
assert.equal(card(doubled, { budget: { amount: 250, currency: "EUR" } }).budget, "~250 EUR", "the limit of the person who looks");
assert.equal(card(trip(), { budget: { amount: 0, currency: "EUR" } }).budget, undefined);
const quick = card(quickGroup);
assert.equal(quick.budget, undefined);
assert.deepEqual([quick.departure, quick.transport, quick.goal], Array(3).fill("Пока не указано"));
const castles = card(trip({ creationState: { ...DEFAULT_TRIP_CREATION_STATE, selectedTripGoal: "castles", selectedTripGoals: ["castles"] } }));
assert.deepEqual([castles.goal, castles.transport], ["По замкам", "Авто"], "a chosen goal is an answer also without a route");

// ── What the browser sends along with a question ──
const context = buildDialogueAiContext(doubled, []);
assert.deepEqual([context.budgetPlanned, context.budgetCurrency, context.tripGoal], [900, "EUR", "castles, nature, gastro"]);
assert.equal(context.places.length, 5);
assert.doesNotMatch(context.tripBrief, /3500|Точки маршрута|Маршрут|Бюджет \(/);
assert.match(context.tripBrief, /замки и усадьбы, природа, еда и гастрономия/);
const quickContext = buildDialogueAiContext(quickGroup, []);
assert.deepEqual([quickContext.budgetPlanned, quickContext.departure, quickContext.tripGoal, quickContext.preferredTransport], Array(4).fill(undefined));
assert.doesNotMatch(quickContext.tripBrief, /Minsk|культура|Предпочитаемый транспорт|Распределение бюджета/);

// ── What the model gets ──
let snapshot: AlesyaTripSnapshot | null = null;
let analysis: object | null = {};
let ragRequest: { includeTripContext?: boolean } = {};
let prompts: string[] = [];
const completion = (content: string) => Response.json({ choices: [{ message: { content } }] });
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const { pathname } = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (pathname.startsWith("/api/billing/access/")) return Response.json({ tier: "PRO" });
  if (pathname === "/api/rag/trip-context") return snapshot ? Response.json(snapshot) : Response.json({}, { status: 503 });
  if (pathname === "/api/rag/context") {
    ragRequest = body;
    return Response.json({ context: "", webUsed: false, tripContextUsed: false, hits: [] });
  }
  assert.equal(pathname, "/api/internal/ai/chat-completions");
  prompts.push(body.messages[0].content);
  if (prompts.length === 1) return analysis ? completion(JSON.stringify(analysis)) : Response.json({}, { status: 502 });
  return completion(/stopId/.test(prompts.at(-1)!) ? '{"candidates":[{"stopId":"s1","reason":"busy_day"}]}' : "Ответ");
}) as typeof fetch;
console.warn = () => {};

async function ask(message: string, aiContext: object = buildDialogueAiContext(trip(), [])) {
  prompts = [];
  const response = await POST(new NextRequest("http://site.test/api/ai/group-chat", {
    method: "POST",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({ message, aiContext: { ...aiContext, locale: "ru" } }),
  }));
  assert.equal(response.status, 200, message);
  const answer = await response.json() as { reply: string; analysis: { alreadySatisfied: boolean; stateObservation: string | null } };
  return { ...answer, prompt: prompts.at(-1)! };
}

const stop = (id: string, name: string) => ({ id, name, day: 1, time: "10:00" });
snapshot = {
  context: "Плановый бюджет: 250 USD", currentCity: "Гродно", budget: { amount: 250, currency: "USD" },
  routeStops: [stop("s1", "Коложская церковь"), stop("s2", "Старый замок")], routeStopsComplete: true,
};
const answered = await ask("Что посмотреть рядом?");
assert.match(answered.prompt, /Плановый бюджет: 250 USD\n/);
assert.match(answered.prompt, /Точки маршрута: Коложская церковь, Старый замок\n/);
assert.doesNotMatch(answered.prompt, /900 EUR|3500|Несвиж/, "the saved trip wins over the copy of the browser");
assert.equal(ragRequest.includeTripContext, false, "the trip is described once");

analysis = { mutationRequested: true };
assert.equal((await ask("поставь бюджет 250 BYN")).analysis.alreadySatisfied, false);
assert.equal((await ask("поставь бюджет 250 USD")).analysis.stateObservation, "Плановый бюджет уже установлен на 250 USD.");
snapshot = { ...snapshot, budget: null };
assert.doesNotMatch((await ask("Хватит ли денег?")).prompt, /Плановый бюджет: (?:900|3500|0)/);

analysis = { routeReduction: false };
assert.equal((await ask("Составь оптимальный маршрут на 3 дня по замкам")).reply, "Ответ");
assert.equal((await ask("Убери из ответа цены и расскажи про маршрут")).reply, "Ответ", "the analyzer decides");
analysis = { routeReduction: true };
assert.match((await ask("Мы не успеваем, что посоветуешь?")).reply, /Коложская церковь/);
analysis = null;
assert.match((await ask("Сократи маршрут")).reply, /Коложская церковь/, "a plain request is understood without the analyzer");
assert.equal((await ask("Какой оптимальный маршрут из Минска в Гродно?")).reply, "Ответ");

snapshot = null;
const spare = await ask("Что посмотреть рядом?");
assert.match(spare.prompt, /Плановый бюджет: 900 EUR/);
assert.match(spare.prompt, /Точки маршрута: Мирский замок/);
assert.equal(ragRequest.includeTripContext, true);

console.log("Alesya answers: all checks passed");
