/** Which trips the "My trips" list shows, which draft the onboarding may continue and what the lists say about a trip. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import type { AppLocale } from "../src/i18n/locales";
import { getLastChatPreview, getTripProgress, getTripTiming } from "../src/lib/groupTripProgress";
import { findIncompleteOnboardingDraft, isOnboardingCreationState, isTripListedInDashboard, isUnfinishedTripShell } from "../src/lib/tripList";
import { buildTripSummaryCardModel, TRIP_SUMMARY_MARKER } from "../src/lib/tripSummarySystemMessage";
import { tripDurationText } from "../src/lib/tripTravelDates";
import type { PreferredTransport } from "../src/onboarding/onboardingTypes";
import type { GroupMessage, Trip } from "../src/types/trip";

const trip = (id: string, creationState: unknown, extra: Partial<Trip> = {}) =>
  ({ id, name: id, ownerId: "me", updatedAt: "2026-10-09T14:00:00Z", creationState, ...extra }) as Trip;
const draft = { onboardingCompleted: false, step: "dates", tripType: "solo" };
const completed = { onboardingCompleted: true, step: "placeholder", tripType: "solo" };
const legacy = { step: "dates", tripType: "solo" };

// An unfinished draft stays hidden even after its dates are entered.
assert.equal(isTripListedInDashboard(trip("draft", draft, { startDate: "2026-11-05" })), false);
// A completed trip is listed and never reused as a draft.
const renamed = trip("renamed", completed, { name: "Москва", startDate: "2026-11-05" });
assert.equal(isTripListedInDashboard(renamed), true);
assert.equal(findIncompleteOnboardingDraft([renamed], "me"), undefined);
// A trip without the marker is an old trip, not a draft that may be overwritten.
const old = trip("legacy", legacy, { name: "Москва", startDate: "2026-11-05" });
assert.equal(isOnboardingCreationState(old.creationState), false);
assert.equal(findIncompleteOnboardingDraft([old], "me"), undefined);
assert.equal(isTripListedInDashboard(old), true);
// The newest unfinished draft is the one to continue.
assert.equal(
  findIncompleteOnboardingDraft([
    renamed,
    trip("older-draft", draft, { updatedAt: "2026-10-01T10:00:00Z" }),
    trip("newer-draft", draft),
  ], "me")?.id,
  "newer-draft",
);
// The unfinished trip of a friend is not a draft of this person, even when it is newer.
const friends = trip("friends-draft", draft, { ownerId: "friend", updatedAt: "2026-10-10T10:00:00Z" });
assert.equal(findIncompleteOnboardingDraft([friends], "me"), undefined);
assert.equal(findIncompleteOnboardingDraft([friends, trip("own-draft", draft)], "me")?.id, "own-draft");
// A trip left on the summary is already in the list: it is a trip, not a draft to continue.
const onSummary = trip("summary", { ...draft, step: "placeholder" }, { startDate: "2026-11-05" });
assert.equal(isTripListedInDashboard(onSummary), true);
assert.equal(findIncompleteOnboardingDraft([onSummary], "me"), undefined);
// An empty shell is left out of the lists, a draft and a listed trip are not shells.
const emptyShell = { onboardingCompleted: false, step: "placeholder", tripType: null };
assert.equal(isUnfinishedTripShell(trip("shell", emptyShell)), true);
assert.equal(isUnfinishedTripShell(trip("draft", draft)), false);
assert.equal(isUnfinishedTripShell(renamed), false);
// A group is not empty as soon as somebody else is in it or invited, even without dates and places.
const people = [{ id: "a" }, { id: "b" }] as Trip["members"];
const invites = [{ id: "i" }] as Trip["pendingInvites"];
assert.equal(isTripListedInDashboard(trip("group", emptyShell, { members: people })), true);
assert.equal(isTripListedInDashboard(trip("invited", emptyShell, { members: people.slice(1), pendingInvites: invites })), true);
assert.equal(isTripListedInDashboard(trip("alone", emptyShell, { members: people.slice(1), pendingInvites: [] })), false);
// An unfinished draft stays out of the list of its organizer also when friends are already invited.
// The friends who joined see it: they have no wizard to continue.
const sharedDraft = (role: string) =>
  trip("shared-draft", draft, { members: people, permissions: { role } as Trip["permissions"] });
assert.equal(isTripListedInDashboard(trip("shared-draft", draft, { members: people })), false);
assert.equal(isTripListedInDashboard(sharedDraft("organizer")), false);
assert.equal(isTripListedInDashboard(sharedDraft("member")), true);

// The groups page: nobody invites themselves.
const chat = (...messages: Partial<GroupMessage>[]) =>
  messages.map((message, index) => ({ id: `m${index}`, userId: "friend", text: "", timestamp: "", type: "user", ...message }) as GroupMessage);
const summary = { type: "system", text: TRIP_SUMMARY_MARKER, userName: "System" } as const;
const member = (id: string) => ({ id, name: id }) as Trip["members"][number];
assert.equal(getTripProgress(trip("solo", completed, { members: [member("me")] })).percent, 0);
assert.equal(getTripProgress(trip("pair", completed, { members: [member("me"), member("friend")] })).steps.invite, true);

// Days are counted to the first day of the trip; a trip whose last day has passed is over.
const evening = new Date(2026, 11, 27, 23, 30);
assert.deepEqual(getTripTiming({ startDate: "2027-01-01", endDate: "2027-01-10" }, evening), { daysToStart: 5, isOver: false });
assert.deepEqual(getTripTiming({ startDate: "2026-12-25", endDate: "2026-12-27" }, evening), { daysToStart: -2, isOver: false });
assert.deepEqual(getTripTiming({ startDate: "2026-05-10", endDate: "2026-05-12" }, evening), { daysToStart: -231, isOver: true });
assert.deepEqual(getTripTiming({ startDate: undefined, endDate: undefined }, evening), { daysToStart: null, isOver: false });

// Counted words follow the number in every language, also when the route was made in another one.
Object.assign(globalThis, { require: createRequire(new URL("../src/i18n/messages.ts", import.meta.url)) });
const { default: i18n, changeAppLanguage } = await import("../src/i18n/config");
const inLanguage = async (language: AppLocale, key: string, counts: number[]) => {
  await changeAppLanguage(language);
  return counts.map((count) => i18n.t(key, { count }));
};
assert.deepEqual(await inLanguage("ru", "common.dayCount", [1, 3, 5, 21]), ["1 день", "3 дня", "5 дней", "21 день"]);
assert.deepEqual(await inLanguage("be", "common.nightCount", [1, 2, 11]), ["1 ноч", "2 ночы", "11 начэй"]);
assert.deepEqual(await inLanguage("ru", "tripWorkspace.chat.active", [1, 2, 7]), ["1 участник в чате", "2 участника в чате", "7 участников в чате"]);
assert.deepEqual(await inLanguage("zh", "groupsMessenger.daysLeft", [1, 5]), ["还剩 1 天", "还剩 5 天"]);
assert.deepEqual(await inLanguage("en", "onboarding.summaryAdults", [1, 2]), ["1 adult", "2 adults"]);
const oneNight = trip("one-night", completed, { startDate: "2027-01-06", endDate: "2027-01-07", route: { totalDuration: "2 дня" } as Trip["route"] });
assert.equal(tripDurationText(oneNight, i18n.t), "2 days");
const card = buildTripSummaryCardModel(oneNight, i18n.getFixedT(null, null, "tripWorkspace.chat.tripSummary"), i18n.t, "en");
assert.equal(card.rows.find((row) => row.id === "dates")?.hint, "2 days · 1 night");

// The last line of a chat under the name of a group, a notice of the service in the language of the page.
assert.equal(getLastChatPreview(trip("new", completed, { groupMessages: chat(summary) }), i18n.t), null);
assert.equal(getLastChatPreview(trip("said", completed, { groupMessages: chat({ text: "Hello" }, summary, { text: "", deleted: true }) }), i18n.t), "Hello");
const left = { type: "system", text: "Анна вышел(а) из поездки.", attachments: [{ type: "system-event", event: "member-left", actorName: "Анна" }] } as const;
assert.equal(getLastChatPreview(trip("left", completed, { groupMessages: chat({ ...left, attachments: [...left.attachments] }) }), i18n.t), "Анна left the trip.");

// Every transport of the wizard has a name in the summary, in every language.
const transports: Record<PreferredTransport, true> = { car: true, train: true, bus: true, flight: true, mixed: true };
for (const language of ["ru", "be", "en", "zh"] as const) {
  await changeAppLanguage(language);
  for (const mode of Object.keys(transports)) {
    const byMode = trip(mode, { ...completed, transport: { preferredTransport: mode } });
    const { rows } = buildTripSummaryCardModel(byMode, i18n.getFixedT(null, null, "tripWorkspace.chat.tripSummary"), i18n.t, language);
    assert.notEqual(rows.find((row) => row.id === "transport")?.value, mode, `${language}: ${mode}`);
  }
}
console.log("trip list checks passed");
