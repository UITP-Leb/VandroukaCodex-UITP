/** Which trips the "My trips" list shows and which draft the onboarding may continue. */
import assert from "node:assert/strict";
import { findIncompleteOnboardingDraft, isOnboardingCreationState, isTripListedInDashboard, isUnfinishedTripShell } from "../src/lib/tripList";
import type { Trip } from "../src/types/trip";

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
// An unfinished draft stays out of the list also when friends are already invited.
assert.equal(isTripListedInDashboard(trip("shared-draft", draft, { members: people })), false);
console.log("trip list checks passed");
