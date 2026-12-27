import {
  resolveTransportNode,
  isSameCity,
} from "../src/lib/transportNodeResolver";
import {
  resolveTransportSegmentAction,
} from "../src/lib/onboardingTransportLinks";
import type { TransportActionType } from "../src/onboarding/onboardingTypes";

type ResolverInput = Parameters<typeof resolveTransportNode>[0];
type Expected = { sameCity: boolean; fromCity?: string; toCity?: string; actionType: TransportActionType };

// A past date turns every segment into "unavailable", so the date moves with today.
const date = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

const cases: Array<{ from: ResolverInput; to: ResolverInput; mode?: "train" | "bus" | "car" | "taxi"; date?: string; expect: Expected }> = [
  { from: "National Art Museum of the Republic of Belarus", to: "MTZ Industrial Tour", mode: "train", date, expect: { sameCity: true, fromCity: "Minsk", toCity: "Minsk", actionType: "local-route" } },
  { from: "Minsk", to: "Brest Fortress", mode: "train", date, expect: { sameCity: false, fromCity: "Minsk", toCity: "Brest", actionType: "train-schedule" } },
  { from: "Minsk", to: "Mir Castle", mode: "train", date, expect: { sameCity: false, fromCity: "Minsk", toCity: "Mir", actionType: "train-schedule" } },
  { from: "Brest Fortress", to: "Belovezhskaya Pushcha", mode: "bus", date, expect: { sameCity: false, fromCity: "Brest", toCity: undefined, actionType: "station-selection-needed" } },
  { from: "Moscow", to: "Minsk", mode: "train", date, expect: { sameCity: false, fromCity: "Moscow", toCity: "Minsk", actionType: "train-schedule" } },
  { from: "Warsaw", to: "Minsk", mode: "train", date, expect: { sameCity: false, fromCity: "Warsaw", toCity: "Minsk", actionType: "train-schedule" } },
  { from: "Minsk", to: "Brest", mode: "train", expect: { sameCity: false, fromCity: "Minsk", toCity: "Brest", actionType: "unavailable" } },
];

let failures = 0;
for (const c of cases) {
  const travelDates = c.date
    ? { startDate: c.date, endDate: c.date, departureDate: c.date, returnDate: null, flexibleDates: false }
    : { startDate: null, endDate: null, departureDate: null, returnDate: null, flexibleDates: false };
  const action = resolveTransportSegmentAction(
    (c.mode ?? "train") as "train",
    c.from,
    c.to,
    travelDates,
    "en",
  );
  const fromN = resolveTransportNode(c.from);
  const toN = resolveTransportNode(c.to);
  const actual: Expected = {
    sameCity: isSameCity(fromN, toN), fromCity: fromN.city, toCity: toN.city, actionType: action.actionType,
  };
  const ok = (Object.keys(c.expect) as Array<keyof Expected>).every((key) => actual[key] === c.expect[key]);
  if (!ok) failures += 1;
  // eslint-disable-next-line no-console
  console.log(ok ? "PASS" : `FAIL, expected ${JSON.stringify(c.expect)}`, JSON.stringify({
    case: `${String(c.from)} -> ${String(c.to)} (${c.mode ?? "train"}, date=${c.date ?? "∅"})`,
    sameCity: actual.sameCity,
    fromCity: fromN.city,
    fromConfidence: fromN.confidence,
    toCity: toN.city,
    toConfidence: toN.confidence,
    actionType: action.actionType,
    actionUrl: action.actionUrl,
    dateRequired: action.dateRequired,
  }));
}

if (failures > 0) process.exit(1);
