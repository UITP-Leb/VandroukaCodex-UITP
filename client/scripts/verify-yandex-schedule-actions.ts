/**
 * verify-yandex-schedule-actions.ts
 *
 * Strict proof script for the Bus / Train action model:
 *   - Bus and Train primary actions NEVER use google.com/maps (driving).
 *   - Bus and Train primary actions NEVER use google.com/search.
 *   - Train links NEVER contain fromName=/toName=/trains/search.
 *   - Bus/Train station params never carry raw POI titles.
 *   - Every case names the action it must produce. A segment with a schedule
 *     also names the two cities that the Yandex search is asked for.
 *   - Same-city Bus/Train segments become local-route (not schedule).
 *   - When schedule is unavailable, the primary action has NO Google Maps
 *     driving URL. Google Maps may appear only as secondaryActionUrl or
 *     as a Car / local-route primary.
 *   - Schedule unavailable always exposes a clear reason key (i18n).
 *   - Card titles must use real POI names, not collapsed "City → City".
 *
 * Run: npx tsx scripts/verify-yandex-schedule-actions.ts
 */
import {
  resolveTransportSegmentAction,
  validateTransportAction,
} from "../src/lib/onboardingTransportLinks";
import type {
  TransportActionType,
  TransportMode,
  TravelDates,
} from "../src/onboarding/onboardingTypes";

const date = (d: string): TravelDates =>
  d
    ? { startDate: d, endDate: d, departureDate: d, returnDate: null, flexibleDates: false }
    : { startDate: null, endDate: null, departureDate: null, returnDate: null, flexibleDates: false };

type Case = {
  label: string;
  mode: TransportMode;
  from: unknown;
  to: unknown;
  date?: string | null;
  expect: TransportActionType;
  /** Cities of the schedule search, required for a schedule action. */
  cities?: [string, string];
};

// A past date turns every segment into "unavailable", so the date moves with today.
const FUTURE_DATE = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
const SCHEDULE_TYPES: TransportActionType[] = ["schedule", "bus-schedule", "train-schedule"];

/** The third and fourth values are the nearest bus hubs. */
const SCREENSHOT_SEGMENTS: Array<[string, string, string, string]> = [
  ["Minsk", "Dzerzhinskaya Hill", "Minsk", "Dzerzhinsk"],
  ["Dzerzhinskaya Hill", "Naliboki Forest", "Dzerzhinsk", "Korelichi"],
  ["Naliboki Forest", "Novogrudok Castle Hill Viewpoint", "Korelichi", "Novogrudok"],
  ["Novogrudok Castle Hill Viewpoint", "Sporovsky Nature Reserve", "Novogrudok", "Bereza"],
  ["Sporovsky Nature Reserve", "Aquatic Warbler's Country Ecotrail", "Bereza", "Ivanovo"],
  ["Aquatic Warbler's Country Ecotrail", "Zvanets Nature Reserve", "Ivanovo", "Drogichin"],
];

const INTERCITY_CASES: Case[] = [
  ...SCREENSHOT_SEGMENTS.map(
    ([from, to, fromHub, toHub]): Case => ({
      label: `bus-${from}->${to}`,
      mode: "bus" as TransportMode,
      from,
      to,
      date: FUTURE_DATE,
      expect: "bus-schedule",
      cities: [fromHub, toHub],
    }),
  ),
  ...SCREENSHOT_SEGMENTS.map(
    ([from, to]): Case => ({
      label: `train-${from}->${to}`,
      mode: "train" as TransportMode,
      from,
      to,
      date: FUTURE_DATE,
      // No railway station belongs to these places.
      expect: "station-selection-needed",
    }),
  ),
  { label: "train-Minsk->Brest Fortress", mode: "train", from: "Minsk", to: "Brest Fortress", date: FUTURE_DATE, expect: "train-schedule", cities: ["Minsk", "Brest"] },
  { label: "train-Minsk->Brest", mode: "train", from: "Minsk", to: "Brest", date: FUTURE_DATE, expect: "train-schedule", cities: ["Minsk", "Brest"] },
  { label: "bus-Minsk->Brest Fortress", mode: "bus", from: "Minsk", to: "Brest Fortress", date: FUTURE_DATE, expect: "bus-schedule", cities: ["Minsk", "Brest"] },
  { label: "bus-Minsk->Mir Castle", mode: "bus", from: "Minsk", to: "Mir Castle", date: FUTURE_DATE, expect: "bus-schedule", cities: ["Minsk", "Mir"] },
  { label: "train-Moscow->Minsk", mode: "train", from: "Moscow", to: "Minsk", date: FUTURE_DATE, expect: "train-schedule", cities: ["Moscow", "Minsk"] },
  { label: "bus-Moscow->Minsk", mode: "bus", from: "Moscow", to: "Minsk", date: FUTURE_DATE, expect: "bus-schedule", cities: ["Moscow", "Minsk"] },
  // With coordinates the card also has a second link: the route on the map.
  { label: "bus-with-map-route", mode: "bus", from: { label: "Minsk", coordinates: [53.8906, 27.5505] }, to: { label: "Brest", coordinates: [52.1003, 23.6806] }, date: FUTURE_DATE, expect: "bus-schedule", cities: ["Minsk", "Brest"] },
  // Same-city → must be local-route
  { label: "train-same-city", mode: "train", from: "National Art Museum of the Republic of Belarus", to: "MTZ Industrial Tour", date: FUTURE_DATE, expect: "local-route" },
  { label: "bus-same-city", mode: "bus", from: "National Art Museum of the Republic of Belarus", to: "MTZ Industrial Tour", date: FUTURE_DATE, expect: "local-route" },
  // No date → unavailable
  { label: "train-no-date", mode: "train", from: "Minsk", to: "Brest", date: null, expect: "unavailable" },
  { label: "bus-no-date", mode: "bus", from: "Minsk", to: "Brest", date: null, expect: "unavailable" },
];

let failures = 0;
const checks = INTERCITY_CASES.length;

for (const c of INTERCITY_CASES) {
  const action = resolveTransportSegmentAction(c.mode, c.from, c.to, date(c.date ?? null ?? ""), "en");
  const errors: string[] = [];
  const primary = action.actionUrl ?? "";
  const isBus = c.mode === "bus";
  const isTrain = c.mode === "train";
  const sameCity = c.label.includes("same-city");
  const isNoDate = c.label.includes("no-date");
  const isSchedule = SCHEDULE_TYPES.includes(action.actionType);

  // 0. The case must reach the action it is written for, otherwise the rules below check nothing.
  if (action.actionType !== c.expect) {
    errors.push(`expected ${c.expect}, got ${action.actionType}`);
  }
  if (c.cities && (action.fromCity !== c.cities[0] || action.toCity !== c.cities[1])) {
    errors.push(`schedule must be searched for ${c.cities.join(" → ")}, got ${action.fromCity} → ${action.toCity}`);
  }

  // 1. Bus primary must NEVER be google.com/maps *unless* it's a same-city
  // local-route (Google Maps transit fallback is the allowed local-route URL).
  const isLocalRoute = action.actionType === "local-route";
  if (isBus && /google\.com\/maps/.test(primary) && !isLocalRoute) {
    errors.push(`bus primary must never be Google Maps: ${primary}`);
  }
  if (isTrain && /google\.com\/maps/.test(primary) && !isLocalRoute) {
    errors.push(`train primary must never be Google Maps: ${primary}`);
  }
  // 2. Bus/train primary must NEVER be google.com/search
  if ((isBus || isTrain) && /google\.com\/search/.test(primary)) {
    errors.push(`${c.mode} primary must never be Google Search: ${primary}`);
  }
  // 3. Train primary must never contain fromName=/toName=/trains/search
  if (/fromName=|toName=|\/trains\/search/i.test(primary)) {
    errors.push(`${c.mode} primary contains forbidden params: ${primary}`);
  }
  // 4. Yandex schedule URL must not carry raw POI words
  if (primary) {
    const isYandex = /travel\.yandex\.ru\/trains\/|rasp\.yandex\.by\/bus\//.test(primary);
    if (
      isYandex &&
      /(museum|castle|fortress|pushcha|reserve|forest|hill|viewpoint|ecotrail|warbler|naliboki|sporov|zvanets|dzerzhinskaya|industrial)/i.test(
        primary,
      )
    ) {
      errors.push(`Yandex URL carries a raw POI word: ${primary}`);
    }
  }
  if (isYandexSegmentWithoutRealYandex(primary, action.actionType)) {
    errors.push(`schedule action URL is not a real Yandex schedule URL: ${primary}`);
  }
  // 5. schedule → provider must be yandex-rasp
  if (isSchedule && action.actionProvider !== "yandex-rasp") {
    errors.push(`schedule provider must be yandex-rasp, got "${action.actionProvider ?? "∅"}"`);
  }
  // 6. schedule-help / station-selection-needed / help / unavailable → primary null + provider none
  if (
    ["schedule-help", "station-selection-needed", "help", "unavailable"].includes(
      action.actionType,
    )
  ) {
    if (primary) errors.push(`${action.actionType} must have null primary, got ${primary}`);
    if (action.actionProvider && action.actionProvider !== "none") {
      errors.push(`${action.actionType} provider must be "none", got "${action.actionProvider}"`);
    }
  }
  // 7. Same-city train/bus → local-route
  if (sameCity && action.actionType !== "local-route" && c.mode !== "car") {
    errors.push(`same-city ${c.mode} must be local-route, got ${action.actionType}`);
  }
  // 8. No-date bus/train → unavailable + dateRequired
  if (isNoDate) {
    if (action.actionType !== "unavailable") {
      errors.push(`no-date ${c.mode} must be unavailable, got ${action.actionType}`);
    }
    if (!action.dateRequired) {
      errors.push(`no-date ${c.mode} must set dateRequired=true`);
    }
  }
  // 9. Card title must NOT be identical "X → X"
  if (action.displayTitle) {
    const [left, right] = action.displayTitle.split("→").map((s) => s.trim());
    if (left && right && left.toLowerCase() === right.toLowerCase() && c.from !== c.to) {
      errors.push(`displayTitle collapses to identical sides: ${action.displayTitle}`);
    }
  }
  // 10. Schedule-unavailable must carry a reason key.
  if (
    ["schedule-help", "station-selection-needed", "help", "unavailable"].includes(
      action.actionType,
    ) &&
    !action.actionReasonKey
  ) {
    errors.push(`${action.actionType} missing actionReasonKey`);
  }
  // 11. Strict validator (defensive) must also pass.
  const validation = validateTransportAction(action);
  if (!validation.valid) errors.push(...validation.errors);
  // 12. Secondary must never be a Yandex schedule URL.
  const secondary = action.secondaryActionUrl;
  if (secondary && /rasp\.yandex\.by|travel\.yandex\.ru/.test(secondary)) {
    errors.push(`secondary must not be a Yandex schedule URL: ${secondary}`);
  }

  const status = errors.length === 0 ? "PASS" : "FAIL";
  if (errors.length) failures += errors.length;
  console.log(`[${status}] ${c.label}`);
  console.log(
    `  displayTitle=${JSON.stringify(action.displayTitle)} actionType=${action.actionType} provider=${action.actionProvider ?? "∅"}`,
  );
  if (primary) console.log(`  primary=${primary}`);
  if (secondary) console.log(`  secondary=${secondary}`);
  if (action.actionReasonKey) console.log(`  reason=${action.actionReasonKey}`);
  if (errors.length) for (const er of errors) console.log(`  ✗ ${er}`);
  console.log("");
}

console.log(
  failures === 0
    ? `\n✅ All ${checks} yandex schedule action checks passed.`
    : `\n❌ ${failures} failure(s) across ${checks} case(s).`,
);
if (failures > 0) process.exit(1);

function isYandexSegmentWithoutRealYandex(primary: string, actionType: string): boolean {
  if (SCHEDULE_TYPES.some((type) => type === actionType) && primary) {
    const isYandex = /rasp\.yandex\.by\/bus\/|travel\.yandex\.ru\/trains\//.test(primary);
    if (!isYandex) return true;
  }
  return false;
}
