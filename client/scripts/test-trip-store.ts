/** What the browser asks the server for when it lists, opens and deletes trips and invites people. */
import assert from "node:assert/strict";
import type { TFunction } from "i18next";
import { ensureTripOnServer } from "../src/lib/ensureTripWorkspaceTrip";
import { initTokens } from "../src/lib/apiClient";
import { inviteErrorText, isInviteEmail } from "../src/lib/inviteEmails";
import { holdTripConnection } from "../src/lib/tripRealtime";
import { useAuthStore } from "../src/store/authStore";
import { useFriendsStore } from "../src/store/friendsStore";
import { useSubscriptionStore } from "../src/store/subscriptionStore";
import { InviteDeliveryError } from "../src/store/trips/membersSlice";
import { useTripsStore } from "../src/store/tripsStore";

const OWNER = "owner";
const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
const apiTrip = (id: string, creationState: unknown, extra: object = {}) => ({
  id, owner_id: OWNER, name: id, created_at: twoHoursAgo, updated_at: twoHoursAgo,
  members: [{ id: OWNER, name: "Owner", email: "owner@qa.invalid", role: "organizer" }],
  creationState, ...extra,
});
const shell = { onboardingCompleted: false, step: "placeholder", tripType: null };
const completed = { ...shell, onboardingCompleted: true, tripType: "solo" };

let answers: Record<string, unknown> = {};
let requests: string[] = [];
let deletionStatus = 204;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), "http://qa.invalid").pathname.replace(/^.*?\/(trips|billing|friends)/, "/$1");
  const request = `${init?.method ?? "GET"} ${path}`;
  requests.push(request);
  if (request.startsWith("DELETE ")) {
    return deletionStatus === 204 ? new Response(null, { status: 204 }) : Response.json({ error: "refused" }, { status: deletionStatus });
  }
  if (request in answers) return Response.json(answers[request]);
  return Response.json({ error: "Trip not found" }, { status: 404 });
}) as typeof fetch;

initTokens("qa-token");
useAuthStore.setState({
  user: { id: OWNER, email: "owner@qa.invalid", name: "Owner" },
  isAuthenticated: true, isGuest: false, isHydrated: true,
} as Partial<ReturnType<typeof useAuthStore.getState>>);
const store = () => useTripsStore.getState();
const unreadIn = (tripId: string) => store().selectTripUnreadCount(tripId, OWNER);
const ids = () => store().trips.map(({ id }) => id).sort();

// Loading the list hides an old empty shell and deletes nothing.
answers = { "GET /trips": [apiTrip("done", completed), apiTrip("shell", shell)] };
await store().fetchTrips();
assert.deepEqual(ids(), ["done"]);
assert.deepEqual(requests, ["GET /trips"]);

// A list that did not come is a failure, not an empty list; the next answer clears it.
answers = {};
await store().fetchTrips();
assert.equal(store().loadFailed, true);
assert.equal(store().isLoading, false);
assert.deepEqual(ids(), ["done"]);
answers = { "GET /trips": [apiTrip("done", completed)] };
await store().fetchTrips();
assert.equal(store().loadFailed, false);

// Deleting a trip deletes this trip only.
useTripsStore.setState((state) => ({ trips: [...state.trips, { ...state.trips[0], id: "other", creationState: shell }] as typeof state.trips }));
requests = [];
await store().deleteTrip("done");
assert.deepEqual(requests, ["DELETE /trips/done"]);
assert.deepEqual(ids(), ["other"]);

// A failed deletion is reported and the trip stays. One that is already gone only leaves the list.
useTripsStore.setState((state) => ({ trips: [...state.trips, { ...state.trips[0], id: "gone" }, { ...state.trips[0], id: "left", ownerId: "friend" }] }));
deletionStatus = 500;
await assert.rejects(store().deleteTrip("gone"));
await assert.rejects(store().deleteTrip("left"));
assert.deepEqual(ids(), ["gone", "left", "other"]);
deletionStatus = 404;
await store().deleteTrip("gone");
await store().deleteTrip("left");
assert.deepEqual(ids(), ["other"]);
deletionStatus = 204;

// A link to a trip the list has not brought yet loads the trip.
answers = { "GET /trips/linked": apiTrip("linked", completed) };
requests = [];
assert.equal(await store().syncTrip("linked"), "synced");
assert.deepEqual(ids(), ["linked", "other"]);

// A deleted or closed trip is reported and forgotten, never created again.
answers = {};
assert.equal(await store().syncTrip("linked"), "missing");
assert.equal(await store().syncTrip("unknown"), "missing");
await ensureTripOnServer("unknown");
assert.deepEqual(ids(), ["other"]);
assert.equal(requests.some((request) => request.startsWith("POST")), false);

// Without the paid plan the chat is not requested, the parts of a page share one check of the plan.
answers = { "GET /billing/access/other": { tier: "FREE", billingMode: "individual", isOrganizer: true } };
requests = [];
await Promise.all([useSubscriptionStore.getState().loadTripAccess("other"), store().fetchGroupMessages("other")]);
assert.deepEqual(requests, ["GET /billing/access/other"]);
// Paid since then: the same call brings the messages.
answers = {
  "GET /billing/access/other": { tier: "PAID", billingMode: "individual", isOrganizer: true },
  "GET /trips/other/messages": { items: [], next_cursor: null },
  "GET /trips/other/messages/read": { last_read_message_id: null },
};
requests = [];
await store().fetchGroupMessages("other");
assert.deepEqual(requests.sort(), Object.keys(answers).sort());

// Preferences count as saved only after the server has taken them, and they come back with the trip.
{
  const filled = { dietaryRestrictions: "no nuts", activityLevel: "low" as const, bringing: "", notes: "" };
  const request = `PATCH /trips/other/members/${OWNER}/preferences`;
  const preferences = () => store().getTripById("other")?.members[0]?.preferences;
  answers = {};
  await assert.rejects(store().updateMemberPreferences("other", OWNER, filled));
  assert.equal(preferences(), undefined);
  answers = { [request]: { preferences: filled } };
  await store().updateMemberPreferences("other", OWNER, filled);
  assert.deepEqual(preferences(), filled);
  const [member] = apiTrip("other", completed).members;
  answers = { "GET /trips/other": apiTrip("other", completed, { members: [{ ...member, preferences: { bringing: "a tent" } }] }) };
  await store().syncTrip("other");
  assert.deepEqual(preferences(), { dietaryRestrictions: "", activityLevel: "medium", bringing: "a tent", notes: "" });
  answers = { "GET /trips/other": apiTrip("other", completed, { members: [{ ...member, preferences: {} }] }) };
  await store().syncTrip("other");
  assert.equal(preferences(), undefined);
}

// Unread messages: the server counts them while the chat is closed, an open chat counts its own list.
{
  const read = "GET /trips/other/messages/read";
  answers = { [read]: { last_read_message_id: null, unread_count: 3 } };
  await store().refreshChatUnread("other");
  assert.equal(unreadIn("other"), 3);
  // A trip loaded again keeps the number.
  answers = { ...answers, "GET /trips/other": apiTrip("other", completed) };
  await store().syncTrip("other");
  assert.equal(unreadIn("other"), 3);

  const closeChat = holdTripConnection("other");
  const message = { id: "00000000-0000-4000-8000-000000000001", user_id: "friend", text: "hi", created_at: twoHoursAgo };
  answers = { "GET /trips/other/messages": { items: [message], next_cursor: null }, [read]: { last_read_message_id: null, unread_count: 1 } };
  await store().fetchGroupMessages("other");
  assert.equal(unreadIn("other"), 1);
  // An answer that arrives when the chat is open again is not needed any more.
  answers = { [read]: { last_read_message_id: null, unread_count: 9 } };
  await store().refreshChatUnread("other");
  assert.equal(unreadIn("other"), 1);
  answers = { "POST /trips/other/messages/read": {} };
  await store().markChatRead("other", message.id);
  assert.equal(unreadIn("other"), 0);
  closeChat();
}

// The plan is unknown until the server answers.
assert.equal(useSubscriptionStore.getState().isLoaded, false);
answers = { "GET /billing/me": { tier: "PAID", subscription: null, payments: [], plans: [] } };
await useSubscriptionStore.getState().loadSubscription();
assert.equal(useSubscriptionStore.getState().isLoaded, true);
assert.equal(useSubscriptionStore.getState().tier, "PAID");
// The form refuses the addresses the server refuses: one of them would stop the whole list.
for (const email of ["anna@example.com", " Anna.K+trip@mail.example.by "]) assert.equal(isInviteEmail(email), true, email);
for (const email of ["", "anna", "anna@example", "anna@@example.com", ".anna@example.com", "an..na@example.com", "анна@example.com", "a b@example.com"]) {
  assert.equal(isInviteEmail(email), false, email);
}

// The organizer learns who was not invited and why.
const say = ((key: string, values?: { names?: string }) => (values?.names ? `${key}(${values.names})` : key)) as unknown as TFunction;
const failure = (email: string, status: "delivery_failed" | "group_full") => ({ email, status });
assert.equal(
  inviteErrorText(new InviteDeliveryError([failure("a@qa.invalid", "delivery_failed"), failure("b@qa.invalid", "group_full")]), say),
  "onboarding.inviteNotSent(a@qa.invalid) tripWorkspace.group.groupFull: b@qa.invalid",
);
assert.equal(inviteErrorText(new Error("offline"), say), "tripWorkspace.group.inviteError");

// A friend link that the server did not make is never handed out, and a failed check is not called invalid.
const friends = () => useFriendsStore.getState();
answers = { "GET /friends/invites/good": { token: "good", inviterName: "Anna" }, "POST /friends/invites": { token: "new", url: "http://qa.invalid/dashboard/friends?invite=new" } };
assert.equal((await friends().createInviteLink()).token, "new");
assert.equal((await friends().previewInvite("good")).ok, true);
assert.deepEqual(await friends().previewInvite("unknown"), { ok: false, code: "invalid" });
assert.deepEqual(await friends().acceptInvite("unknown"), { ok: false, code: "invalid" });
const answer = globalThis.fetch;
globalThis.fetch = (async () => Response.json({ error: "down" }, { status: 500 })) as typeof fetch;
await assert.rejects(friends().createInviteLink());
assert.deepEqual(await friends().previewInvite("good"), { ok: false, code: "unavailable" });
assert.deepEqual(await friends().acceptInvite("good"), { ok: false, code: "unavailable" });
assert.deepEqual(friends().friends, []);
assert.deepEqual(friends().outgoingInvites.map(({ token }) => token), ["new"]);
globalThis.fetch = answer;
console.log("trip store checks passed");
