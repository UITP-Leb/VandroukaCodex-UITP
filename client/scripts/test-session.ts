/** Session of the browser: one refresh at a time, no answer outlives its session, no data outlives its account. */
import assert from "node:assert/strict";

// ── A browser page: storage, location and a server that answers when told to ──
const stored = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, String(value)),
  removeItem: (key: string) => void stored.delete(key),
};
const listeners: Array<(event: { key: string }) => void> = [];
let reloads = 0;
const location = { pathname: "/ru/dashboard/trips", search: "", hash: "", origin: "http://app.test", href: "http://app.test/", reload: () => void (reloads += 1) };
Object.assign(globalThis, {
  localStorage,
  sessionStorage: localStorage,
  window: {
    location,
    localStorage,
    sessionStorage: localStorage,
    addEventListener: (type: string, listener: (event: { key: string }) => void) => { if (type === "storage") listeners.push(listener); },
    removeEventListener: () => {},
  },
});

type Request = { method: string; path: string; authorization?: string; signal?: AbortSignal; answer: (status: number, body: unknown) => void };
let requests: Request[] = [];
globalThis.fetch = ((url: string, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
  const { pathname } = new URL(url, "http://app.test");
  init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  requests.push({
    method: init.method ?? "GET",
    path: pathname,
    authorization: (init.headers as Record<string, string>)?.Authorization,
    signal: init.signal ?? undefined,
    answer: (status, body) => resolve(new Response(JSON.stringify(body), { status })),
  });
})) as typeof fetch;

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const sent = (path: string, method = "GET") => requests.filter((item) => item.path.endsWith(path) && item.method === method);

const { api } = await import("../src/lib/apiClient");
const { useAuthStore } = await import("../src/store/authStore");
const { useProfileStore } = await import("../src/store/profileStore");
const { useFriendsStore } = await import("../src/store/friendsStore");
// Bookmarks saved before their owner was recorded stay with the account that opens them first.
stored.set("vandrouka.bookmarks", JSON.stringify({ state: { savedIds: ["earlier"] }, version: 0 }));
const { useBookmarksStore } = await import("../src/store/bookmarksStore");

const anna = { id: "anna", email: "anna@example.test", name: "Anna", profileComplete: true };
const boris = { id: "boris", email: "boris@example.test", name: "Boris", profileComplete: true };
const state = () => useAuthStore.getState();

// The page start waits for a slow session, and a request made meanwhile joins it.
useAuthStore.setState({ user: anna, isAuthenticated: true, isHydrated: false });
const start = state().initializeAuth();
await tick(320);
assert.equal(state().isHydrated, true, "a slow session does not hold the page back");
const trips = api.get("/trips");
await tick();
assert.equal(sent("/api/auth/session").length, 1, "one refresh for the page start and the first request");
sent("/api/auth/session")[0]!.answer(200, { user: anna, accessToken: "token-anna" });
await start;
await tick();
assert.equal(sent("/trips")[0]!.authorization, "Bearer token-anna");
sent("/trips")[0]!.answer(200, []);
await trips;

// A request that the page no longer needs ends at once and is not repeated.
const unneeded = new AbortController();
const search = api.get("/locations/catalog", { skipAuth: true, signal: unneeded.signal });
await tick();
unneeded.abort();
await assert.rejects(search);
assert.equal(sent("/locations/catalog")[0]!.signal!.aborted, true);
await tick(450);
assert.equal(sent("/locations/catalog").length, 1);

// A request to a person who had asked first is an accepted one: the friend appears without a reload.
const waiting = { token: "t", inviterId: "f", inviterName: "Friend", inviterEmail: "friend@example.test" };
useFriendsStore.setState({ incomingRequests: [waiting] as never });
const mutual = useFriendsStore.getState().sendFriendRequest("Friend@example.test");
await tick();
sent("/friends/requests", "POST")[0]!.answer(202, { friend: { id: "f", name: "Friend", email: "friend@example.test", note: "", shared: 0, avatar: "F" } });
await mutual;
assert.deepEqual(useFriendsStore.getState().friends.map((friend) => friend.id), ["f"]);
assert.deepEqual(useFriendsStore.getState().incomingRequests, []);

// Signing out empties the stores of the account, and a late answer does not fill them again.
useProfileStore.setState((current) => ({ profile: { ...current.profile, name: "Anna", bio: "secret" } }));
useFriendsStore.setState({ friends: [{ id: "f", name: "Friend", email: "friend@example.test", note: "", shared: 0, avatar: "" }] });
const lateProfile = useProfileStore.getState().loadRemoteProfile();
await tick();
void state().logout();
sent("/profile")[0]!.answer(200, { profile: { name: "Anna", bio: "secret", language: "ru" } });
await lateProfile;
assert.equal(useProfileStore.getState().profile.bio, "");
assert.deepEqual(useFriendsStore.getState().friends, []);
assert.ok(![...stored.values()].some((value) => /secret|friend@example/.test(value)), "nothing stays in the browser storage");
assert.equal(state().signedOut, true);

// Bookmarks have no copy on the server: each account finds its own list again.
const bookmarks = () => useBookmarksStore.getState();
assert.deepEqual(bookmarks().savedIds, ["earlier"]);
bookmarks().toggleSave("saved-by-anna");
state().loginWithOAuth({ accessToken: "token-boris", user: boris });
assert.deepEqual(bookmarks().savedIds, []);
bookmarks().toggleSave("saved-by-boris");
void state().logout();
state().loginWithOAuth({ accessToken: "token-anna", user: anna });
assert.deepEqual(bookmarks().savedIds, ["earlier", "saved-by-anna"]);
void state().logout();

// A session check that answers after the sign-in changes nothing, in the page or in the cookies.
requests = [];
useAuthStore.setState({ isHydrated: false });
const early = state().initializeAuth();
await tick();
state().loginWithOAuth({ accessToken: "token-anna", user: anna });
assert.equal(sent("/api/auth/session")[0]!.signal!.aborted, true, "its cookies cannot replace the new ones");
sent("/api/auth/session")[0]!.answer(200, { user: null, accessToken: null });
await early;
assert.equal(state().user?.id, "anna");
assert.equal(state().isAuthenticated, true);

// Another tab signed in as someone else: this page sends nothing in their name.
requests = [];
const message = api.post("/trips/1/messages", { text: "hi" });
await tick();
sent("/messages", "POST")[0]!.answer(401, {});
await tick();
sent("/api/auth/session")[0]!.answer(200, { user: boris, accessToken: "token-boris" });
await assert.rejects(message, (error: { status?: number }) => error.status === 401);
assert.equal(sent("/messages", "POST").length, 1);
assert.equal(state().user?.id, "boris");
assert.equal(reloads, 1, "the page opens again for the new person");

// The same through the storage event, without waiting for an expired token.
const persisted = (user: unknown) => stored.set("auth-storage", JSON.stringify({ state: { user, isAuthenticated: Boolean(user) }, version: 0 }));
persisted(anna);
listeners.forEach((listener) => listener({ key: "auth-storage" }));
assert.equal(reloads, 2);
persisted(null);
listeners.forEach((listener) => listener({ key: "auth-storage" }));
assert.equal(state().isAuthenticated, false, "signed out together with the other tab");

// ── A failure without an answer is worded in the language of the page, for requests and for forms ──
const { default: i18n, changeAppLanguage } = await import("../src/i18n/config");
const { authErrorMessage } = await import("../src/lib/authErrorMessage");
const answering = globalThis.fetch;
const spoken: Record<string, string[]> = {};
const failure = (request: Promise<unknown>) => request.then(() => assert.fail("the request succeeded"), (error: Error) => error);
for (const locale of ["ru", "be", "en", "zh"] as const) {
  await changeAppLanguage(locale);
  location.pathname = `/${locale}/dashboard/trips`;
  const send = async (fetchMock: (init: RequestInit) => Promise<Response>, timeoutMs?: number) => {
    globalThis.fetch = ((_url: string, init: RequestInit) => fetchMock(init)) as typeof fetch;
    return (await failure(api.post("/friends", {}, { skipAuth: true, timeoutMs }))).message;
  };
  const refused = (status: number) => async () => new Response("<html>", { status, statusText: "Some English text" });
  const lost = async (): Promise<Response> => { throw new TypeError("Failed to fetch"); };
  spoken[locale] = [
    await send(lost),
    await send((init) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))), 1),
    await send(refused(502)),
    await send(refused(500)),
    await send(refused(404)),
    authErrorMessage(await failure(lost()), i18n.t, "auth.verifyError"),
    authErrorMessage(await failure(state().login("anna@example.test", "password-1")), i18n.t),
  ];

  // The picture is sent past the common client, but its refusal speaks the same language.
  let asked: string | undefined;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    asked = (init.headers as Record<string, string>)["Accept-Language"];
    return new Response("<html>", { status: 413 });
  }) as typeof fetch;
  spoken[locale]!.push(authErrorMessage(await failure(state().uploadAvatar(new File(["x"], "photo.png"))), i18n.t, "profile.avatarUploadError"));
  assert.equal(asked, locale);
}
spoken.ru!.forEach((text, index) => {
  assert.match(text, /[а-я]{3}/);
  assert.match(spoken.be![index]!, /[а-яўі]{3}/);
  assert.match(spoken.en![index]!, /^[\x20-\x7e]+$/);
  assert.match(spoken.zh![index]!, /[\u4e00-\u9fff]/);
  assert.equal(new Set(Object.values(spoken).map((texts) => texts[index])).size, 4, text);
});
assert.ok(!spoken.en!.some((text) => /Failed to fetch|Some English text/.test(text)));
globalThis.fetch = answering;

// ── The session route: the refresh token behind it works once ──
process.env.BACKEND_URL = "http://backend.test";
const { NextRequest } = await import("next/server");
const route = await import("../src/app/api/auth/session/route");
let live = "refresh-0";
let issued = 0;
const revoked: string[] = [];
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  const { pathname } = new URL(url);
  await tick(5);
  if (pathname === "/api/auth/me") return Response.json(anna);
  const { refreshToken } = JSON.parse(String(init.body)) as { refreshToken: string };
  if (pathname === "/api/auth/logout") { revoked.push(refreshToken); return new Response(null, { status: 204 }); }
  if (refreshToken !== live) return Response.json({ error: "Invalid refresh token" }, { status: 401 });
  issued += 1;
  live = `refresh-${issued}`;
  return Response.json({ accessToken: `access-${issued}`, refreshToken: live });
}) as typeof fetch;
const ask = (method: "GET" | "DELETE", refreshToken: string) =>
  route[method](new NextRequest("http://app.test/api/auth/session", { method, headers: { cookie: `vandrouka.refreshToken=${refreshToken}` } }));

const first = await ask("GET", "refresh-0");
const second = await ask("GET", "refresh-0");
assert.deepEqual([first.status, second.status], [200, 200], "a second tab with the same cookie stays signed in");
assert.equal(second.cookies.get("vandrouka.refreshToken")?.value, "refresh-1");
assert.equal(issued, 1);
assert.equal((await ask("GET", "unknown")).status, 401);
// Signing out also ends the pair that the browser has not received yet.
await ask("DELETE", "refresh-0");
assert.deepEqual(revoked, ["refresh-0", "refresh-1"]);
live = "none";
assert.equal((await ask("GET", "refresh-0")).status, 401);
// The page words an unavailable service itself, in the language of the visitor.
globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
const silent = await ask("GET", "refresh-9");
assert.deepEqual([silent.status, await silent.json()], [503, { code: "SESSION_UNAVAILABLE" }]);
console.log("session checks passed");
process.exit(0);
