import assert from "node:assert/strict";
import {
  GUEST_PLANNER_MAX_STORAGE_BYTES,
  guestRouteDuration,
  parseGuestImportDraft,
  parsePlannerSession,
} from "../src/lib/guestPlanner.js";
import { citiesMatchingTranslation, regionsMatchingTranslation } from "../src/lib/catalogLocalization.js";
import { safePostAuthRedirect } from "../src/lib/postAuthRedirect.js";
import { estimateAlesyaTripBudget } from "../src/lib/alesyaBudgetGuard.js";
import { DEFAULT_TRIP_CREATION_STATE } from "../src/types/tripCreationState.js";
import type { Trip } from "../src/store/tripsStore.js";

const now = Date.parse("2026-07-31T12:00:00.000Z");
const validForm = {
  draftId: "80000000-0000-4000-8000-000000000001",
  departure: { label: "Moscow", country: "Russia", city: "Moscow" },
  destination: "belarus",
  startDate: "2026-08-10",
  endDate: "2026-08-12",
  travelers: 2,
  budget: 0,
  interests: ["culture"],
  poiIds: ["qa-poi-mir-culture"],
  locale: "en",
};
const session = JSON.stringify({ version: 1, expiresAt: now + 60_000, step: 2, form: validForm });
assert.equal(parsePlannerSession(session, now)?.step, 2);
assert.equal(parsePlannerSession(JSON.stringify({ version: 2, expiresAt: now + 60_000, step: 2, form: validForm }), now), null);
assert.equal(parsePlannerSession(JSON.stringify({ version: 1, expiresAt: now - 1, step: 2, form: validForm }), now), null);
assert.equal(parsePlannerSession(JSON.stringify({ version: 1, expiresAt: now + 60_000, step: 2, form: { ...validForm, poiIds: ["1", "2", "3", "4", "5", "6"] } }), now), null);
assert.equal(parsePlannerSession("x".repeat(GUEST_PLANNER_MAX_STORAGE_BYTES + 1), now), null);

// The chosen places come back with their names; a draft of an earlier version has none.
const chosen = { id: "qa-poi-mir-culture", names: { ru: "Мирский замок", en: "Mir Castle", be: "Мірскі замак", zh: "米尔城堡" }, isFree: true };
const stored = (places: unknown) => JSON.stringify({ version: 1, expiresAt: now + 60_000, step: 2, form: validForm, places });
assert.deepEqual(parsePlannerSession(session, now)?.places, []);
assert.deepEqual(parsePlannerSession(stored([chosen, null, { id: "broken", names: {}, isFree: true }]), now)?.places, [chosen]);
assert.deepEqual(parsePlannerSession(stored("broken"), now)?.places, []);

// The search sends the Russian names of what the visitor calls Brest or Brest Region.
assert.ok(citiesMatchingTranslation("brest", "en").includes("Брест"));
assert.deepEqual(regionsMatchingTranslation("Brest Region", "en"), ["Брестская область"]);
assert.deepEqual(regionsMatchingTranslation("Брестская", "ru"), []);

assert.deepEqual(guestRouteDuration(7_180), { hours: 2, minutes: 0 });
assert.deepEqual(guestRouteDuration(3_569), { hours: 0, minutes: 59 });
assert.deepEqual(guestRouteDuration(5_400), { hours: 1, minutes: 30 });
assert.deepEqual(guestRouteDuration(20), { hours: 0, minutes: 0 });

// An imported trip is estimated for the people it is planned for until somebody joins.
const people = (memberCount: number, workspaceMode: "solo" | "group") =>
  estimateAlesyaTripBudget({
    members: Array.from({ length: memberCount }, (_, index) => ({ id: String(index) })),
    workspaceMode,
    startDate: "2026-08-10",
    endDate: "2026-08-12",
    creationState: { ...DEFAULT_TRIP_CREATION_STATE, travelers: 3 },
  } as unknown as Trip).travelerCount;
assert.deepEqual([people(1, "group"), people(2, "group"), people(1, "solo")], [3, 2, 1]);

const importDraft = JSON.stringify({
  version: 1,
  expiresAt: new Date(now + 60_000).toISOString(),
  token: "signed.payload.token-with-safe-length",
  summary: { startDate: "2026-08-10", endDate: "2026-08-12", budget: 0, travelers: 2, placeNames: ["Mir Castle"] },
});
assert.equal(parseGuestImportDraft(importDraft, now)?.summary.placeNames.length, 1);
assert.equal(parseGuestImportDraft(importDraft, now + 120_000), null);
assert.equal(parseGuestImportDraft(importDraft.replace("Mir Castle", "x".repeat(200)), now), null);

assert.equal(safePostAuthRedirect("/en/planner/import"), "/en/planner/import");
assert.equal(safePostAuthRedirect("https://evil.example/steal"), null);
assert.equal(safePostAuthRedirect("//evil.example/steal"), null);
assert.equal(safePostAuthRedirect("/planner\\evil"), null);

console.log("guest planner client contract passed");
