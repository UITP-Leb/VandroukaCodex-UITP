/** The messages the browser keeps: joined pages, repeats, the read mark and the key of a repeated message. */
import assert from "node:assert/strict";
import { splitMessageText } from "../src/components/chat/groupChatFormat";
import { sendKey } from "../src/components/chat/sendKey";
import { getAccessToken, initTokens } from "../src/lib/apiClient";
import { getSocketToken } from "../src/lib/socketToken";
import { useAuthStore } from "../src/store/authStore";
import { applyLatestPage } from "../src/store/trips/mapping";
import { useTripsStore, type GroupMessage, type Trip } from "../src/store/tripsStore";

const start = Date.parse("2026-10-09T10:00:00Z");
const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const message = (n: number, extra: Partial<GroupMessage> = {}): GroupMessage => ({
  id: idOf(n), userId: "friend", text: `message ${n}`, timestamp: new Date(start + n * 60_000).toISOString(), type: "user", ...extra,
});
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => message(from + index));
const numbers = (messages: GroupMessage[]) => messages.map((item) => Number(item.id.slice(-12)));
const idsOf = (messages: GroupMessage[]) => new Set(messages.map((item) => item.id));

// Missed, edited and deleted messages after a break; an arrival during the request stays.
{
  const shown = range(1, 5);
  const arrived = message(8);
  const page = [message(1), message(2, { text: "edited" }), message(4), message(5), message(6), message(7)];
  const joined = applyLatestPage({ groupMessages: [...shown, arrived], chatNextCursor: null }, page, null, idsOf(shown));
  assert.deepEqual(numbers(joined.groupMessages), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(joined.groupMessages[1].text, "edited");
  assert.equal(joined.groupMessages[2].deleted, true);
  assert.equal(joined.groupMessages[2].text, "");
  assert.equal(joined.groupMessages[7].deleted, undefined);
  assert.equal(joined.chatHasMore, false);
}

// Older pages stay loaded, together with the place to continue from.
{
  const shown = range(1, 60);
  const joined = applyLatestPage({ groupMessages: shown, chatNextCursor: "before-1" }, range(12, 61), "before-12", idsOf(shown));
  assert.deepEqual(numbers(joined.groupMessages), numbers(range(1, 61)));
  assert.equal(joined.groupMessages.some((item) => item.deleted), false);
  assert.equal(joined.chatNextCursor, "before-1");
  // The whole history is on the screen: there is nothing to continue.
  assert.equal(applyLatestPage({ groupMessages: shown, chatNextCursor: null }, range(12, 61), "before-12", idsOf(shown)).chatHasMore, false);
}

// More was missed than fits on a page: the gap is loaded on demand instead of being hidden.
{
  const shown = range(1, 20);
  const joined = applyLatestPage({ groupMessages: shown, chatNextCursor: null }, range(51, 100), "before-51", idsOf(shown));
  assert.deepEqual(numbers(joined.groupMessages), numbers(range(51, 100)));
  assert.equal(joined.chatNextCursor, "before-51");
  assert.equal(joined.chatHasMore, true);
}

// A note of the browser itself is not on the server and is not taken for a deleted message.
{
  const note = message(3, { id: "ai-persist-failed-trip-1", type: "system" });
  const joined = applyLatestPage({ groupMessages: [note], chatNextCursor: null }, range(1, 5), null, idsOf([note]));
  assert.equal(joined.groupMessages.find((item) => item.id === note.id)?.deleted, undefined);
}

const answers: Record<string, unknown> = {};
const requests: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname, searchParams } = new URL(String(input), "http://qa.invalid");
  const request = `${init?.method ?? "GET"} ${pathname.replace(/^.*?\/(trips|billing|auth)/, "/$1")}`;
  requests.push(request);
  if (request.startsWith("GET /billing/access/")) return Response.json({ tier: "PAID" });
  const key = searchParams.has("cursor") ? `${request} older` : request;
  if (key in answers) return Response.json(answers[key]);
  return request.startsWith("POST ") ? new Response(null, { status: 204 }) : Response.json({ error: "Not found" }, { status: 404 });
}) as typeof fetch;

const token = (minutes: number) => {
  const body = Buffer.from(JSON.stringify({ sub: "me", exp: Math.floor(Date.now() / 1000) + minutes * 60 })).toString("base64url");
  return `header.${body}.signature`;
};
initTokens(token(15));
useAuthStore.setState({
  user: { id: "me", email: "me@qa.invalid", name: "Me" }, isAuthenticated: true, isGuest: false, isHydrated: true,
} as Partial<ReturnType<typeof useAuthStore.getState>>);
const store = () => useTripsStore.getState();
const trip = () => store().trips[0];
const row = (n: number) => ({ id: idOf(n), user_id: "friend", user_name: "Friend", text: `message ${n}`, type: "user", created_at: new Date(start + n * 60_000).toISOString() });
const apiTrip = {
  id: "trip", owner_id: "me", name: "Trip", created_at: new Date(start).toISOString(), updated_at: new Date(start).toISOString(),
  members: [{ id: "me", name: "Me", role: "organizer" }, { id: "friend", name: "Friend", role: "member" }],
  creationState: { onboardingCompleted: true, step: "placeholder", tripType: "friends" },
};
answers["GET /trips"] = [apiTrip];
answers["GET /trips/trip"] = apiTrip;
answers["GET /trips/trip/messages"] = { items: [row(3), row(4)], next_cursor: "before-3" };
answers["GET /trips/trip/messages older"] = { items: [row(1), row(2)], next_cursor: "before-1" };
answers["GET /trips/trip/messages/read"] = { last_read_message_id: idOf(3) };

await store().fetchTrips();
assert.equal(await store().fetchGroupMessages("trip"), true);
await store().loadMoreGroupMessages("trip");
store().setLiveLocation("trip", { userId: "friend", userName: "Friend", lat: 53.9, lng: 27.5, at: start });

// Loading the trip or the list again leaves the chat as it was.
const chatOf = ({ groupMessages, chatNextCursor, chatHasMore, lastReadMessageId, liveLocations }: Trip) =>
  ({ messages: numbers(groupMessages), chatNextCursor, chatHasMore, lastReadMessageId, liveLocations: liveLocations.length });
const expected = { messages: [1, 2, 3, 4], chatNextCursor: "before-1", chatHasMore: true, lastReadMessageId: idOf(3), liveLocations: 1 };
assert.deepEqual(chatOf(trip()), expected);
await store().syncTrip("trip");
assert.deepEqual(chatOf(trip()), expected);
await store().fetchTrips();
assert.deepEqual(chatOf(trip()), expected);
await store().fetchGroupMessages("trip");
assert.deepEqual(chatOf(trip()), expected);

// Edits and deletions in the older pages that are on the screen were missed as well.
answers["GET /trips/trip/messages older"] = { items: [{ ...row(1), text: "edited" }], next_cursor: "before-1" };
await store().fetchGroupMessages("trip");
assert.equal(trip().groupMessages[0].text, "edited");
assert.equal(trip().groupMessages[1].deleted, true);
assert.deepEqual(chatOf(trip()), expected);

// Of two overlapping requests the later one counts, whichever is answered first.
{
  const answer = globalThis.fetch;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const early = Response.json(answers["GET /trips/trip/messages"]);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("/messages?")) return answer(input, init);
    await held;
    return early;
  }) as typeof fetch;
  const first = store().fetchGroupMessages("trip");
  await new Promise((resolve) => setTimeout(resolve, 0));
  globalThis.fetch = answer;
  answers["GET /trips/trip/messages"] = { items: [{ ...row(3), text: "edited" }], next_cursor: "before-3" };
  await store().fetchGroupMessages("trip");
  release();
  await first;
  assert.equal(trip().groupMessages.find((item) => item.id === idOf(3))?.text, "edited");
  assert.equal(trip().groupMessages.find((item) => item.id === idOf(4))?.deleted, true);
}

// What changes while the history is on its way is newer than the answer.
{
  answers["GET /trips/trip/messages"] = { items: [row(3), row(4)], next_cursor: "before-3" };
  await store().fetchGroupMessages("trip");
  const answer = globalThis.fetch;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await answer(input, init);
    if (String(input).includes("/messages?")) await held;
    return response;
  }) as typeof fetch;
  const loading = store().fetchGroupMessages("trip");
  await new Promise((resolve) => setTimeout(resolve, 0));
  store().updateGroupMessage("trip", idOf(3), { reactions: [{ emoji: "👍", userIds: ["me"] }] });
  store().removeGroupMessage("trip", idOf(4));
  release();
  await loading;
  globalThis.fetch = answer;
  const shown = (n: number) => trip().groupMessages.find((item) => item.id === idOf(n));
  assert.equal(shown(3)?.reactions?.length, 1);
  assert.equal(shown(4)?.deleted, true);
  // The next answer was read after the changes and counts again.
  await store().fetchGroupMessages("trip");
  assert.equal(shown(3)?.reactions?.length, 0);
  assert.equal(shown(4)?.deleted, undefined);
}

// The answer to the author's request and the live event bring the same message.
store().addGroupMessage("trip", message(5));
store().addGroupMessage("trip", message(5, { userName: "Friend" }));
assert.deepEqual(numbers(trip().groupMessages), [1, 2, 3, 4, 5]);

// A mark is reported once and changes nothing the second time.
requests.length = 0;
await store().markChatRead("trip", idOf(5));
const marked = trip();
await store().markChatRead("trip", idOf(5));
assert.equal(trip(), marked);
assert.deepEqual(requests, ["POST /trips/trip/messages/read"]);

// The same content after a failure is the same message, everything else is a new one.
const key = sendKey("hello", null);
assert.equal(sendKey("hello", { key, content: "hello" }), key);
assert.notEqual(sendKey("hello, all", { key, content: "hello" }), key);
assert.notEqual(sendKey("hello", null), key);

// A live connection asks for a new token when the present one has expired or was refused.
answers["GET /auth/session"] = { accessToken: token(14), user: { id: "me", email: "me@qa.invalid", name: "Me" } };
requests.length = 0;
assert.equal(await getSocketToken(false), getAccessToken());
assert.deepEqual(requests, []);
await getSocketToken(true);
assert.deepEqual(requests, ["GET /auth/session"]);
initTokens(token(-1));
requests.length = 0;
assert.equal(await getSocketToken(false), (answers["GET /auth/session"] as { accessToken: string }).accessToken);
assert.deepEqual(requests, ["GET /auth/session"]);

// Addresses in a message are links without the marks around them; "@" inside an address is not a name.
const partsOf = (text: string) => splitMessageText(text).map((part) => (part.type === "text" ? part.text : { [part.type]: part.text }));
assert.deepEqual(partsOf("Look, @Анна: https://maps.example/@53.45,26.47,17z (or http://a.example/b_(c)). Ok?"), [
  "Look, ", { mention: "@Анна" }, ": ", { link: "https://maps.example/@53.45,26.47,17z" }, " (or ", { link: "http://a.example/b_(c)" }, ").", " Ok?",
]);
assert.deepEqual(partsOf("https://... javascript:alert(1)"), ["https://", "...", " javascript:alert(1)"]);
assert.deepEqual(partsOf("no address"), ["no address"]);

console.log("group chat: ok");
