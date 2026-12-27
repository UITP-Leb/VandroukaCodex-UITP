/** Several members change one trip at the same time: what the browser sends and what it keeps. */
import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import { ApiError, initTokens } from "../src/lib/apiClient";
import { saveOwnChoice } from "../src/lib/ownPlaceChoice";
import { requireStop, saveRouteEdit, type SavedRoute } from "../src/lib/routeEdits";
import { prefetchTripWorkspaceSections, tripQueryKeys } from "../src/lib/tripQueryKeys";
import {
  RECONNECTED,
  changesTripCard,
  changesUnreadMessages,
  endsTripAccess,
  hasChatConnection,
  holdTripConnection,
  onChatConnectionChange,
  onTripEvent,
  publishTripEvent,
  sectionsChangedBy,
} from "../src/lib/tripRealtime";
import type { TripLocationSelection } from "../src/hooks/useTripWorkspaceSections";
import { useAuthStore } from "../src/store/authStore";
import { useTripsStore } from "../src/store/tripsStore";
import type { RouteStop } from "../src/types/tripRoute";
import type { Trip } from "../src/types/trip";

type Sent = { method: string; body: Record<string, any> };
let sent: Sent[] = [];
let answer: (request: Sent) => { status?: number; body: unknown };
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const { searchParams } = new URL(String(input), "http://qa.invalid");
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (searchParams.has("revision")) body.revision = Number(searchParams.get("revision"));
  const request = { method: init?.method ?? "GET", body };
  sent.push(request);
  const { status = 200, body: answered } = answer(request);
  return Response.json(answered, { status });
}) as typeof fetch;
initTokens("qa-token");

// ── The route ──
const stop = (id: string, time = "10:00") =>
  ({ id, type: "attraction", day: 1, time, name: id, coordinates: [53, 27] }) as unknown as RouteStop;
const names = (route: { stops: RouteStop[] }) => route.stops.map(({ id }) => id);
let onServer: SavedRoute;
const routeServer = ({ method, body }: Sent) => {
  if (method === "GET") return { body: onServer };
  if (body.revision !== onServer.revision) {
    return { status: 409, body: { error: "changed", code: "ROUTE_REVISION_CONFLICT", route: onServer } };
  }
  onServer = { stops: body.stops, legs: body.legs, revision: `${onServer.revision}+` };
  return { body: onServer };
};
const withTime = (id: string, time: string) => (route: SavedRoute) => {
  requireStop(route, id);
  return { stops: route.stops.map((item) => (item.id === id ? { ...item, time } : item)), legs: route.legs };
};

// Another member has added a stop since the page was loaded: both changes stay.
answer = routeServer;
const loaded = { stops: [stop("castle")], legs: [], revision: "1" };
onServer = { stops: [stop("castle"), stop("museum")], legs: [], revision: "2" };
let saved = await saveRouteEdit("trip", loaded, withTime("castle", "12:30"));
assert.deepEqual(names(saved), ["castle", "museum"]);
assert.equal(saved.stops[0]!.time, "12:30");
assert.deepEqual(sent.map(({ method, body }) => [method, body.revision]), [["PUT", "1"], ["PUT", "2"]]);

// A route that has not loaded is read before it is changed.
sent = [];
saved = await saveRouteEdit("trip", null, (route) => ({ stops: [...route.stops, stop("event")], legs: route.legs }));
assert.deepEqual(names(saved), ["castle", "museum", "event"]);
assert.deepEqual(sent.map(({ method }) => method), ["GET", "PUT"]);

// When it cannot be read, nothing is saved.
sent = [];
answer = () => ({ status: 400, body: { error: "no answer" } });
await assert.rejects(saveRouteEdit("trip", null, (route) => route), ApiError);
assert.deepEqual(sent.map(({ method }) => method), ["GET"]);

// The stop was removed by somebody else: the edit fails and does not bring it back.
sent = [];
answer = routeServer;
onServer = { stops: [stop("museum")], legs: [], revision: "9" };
await assert.rejects(saveRouteEdit("trip", loaded, withTime("castle", "13:00")), /ROUTE_STOP_GONE/);
assert.deepEqual(names(onServer), ["museum"]);

// It gives up when the route keeps changing.
sent = [];
let revision = 100;
answer = () => ({
  status: 409,
  body: { error: "changed", code: "ROUTE_REVISION_CONFLICT", route: { ...onServer, revision: String((revision += 1)) } },
});
await assert.rejects(saveRouteEdit("trip", onServer, (route) => route), ApiError);
assert.equal(sent.length, 3);

// The first answer about the whole trip may arrive after a change: it does not take the change back.
const cache = new QueryClient();
const shownRoute = () => cache.getQueryData<SavedRoute>(tripQueryKeys.route("trip"))?.revision;
answer = () => ({ body: { route: { stops: [], legs: [], revision: "first" } } });
await prefetchTripWorkspaceSections(cache, "trip");
assert.equal(shownRoute(), "first");
const slowAnswer = prefetchTripWorkspaceSections(cache, "trip");
cache.setQueryData(tripQueryKeys.route("trip"), { stops: [], legs: [], revision: "changed" });
await slowAnswer;
assert.equal(shownRoute(), "changed");
cache.clear();

// ── A place that several members choose ──
const trip = { members: [{ id: "anna", membershipId: "m-anna" }, { id: "boris", membershipId: "m-boris" }] } as Trip;
const selection = (assignedMembershipIds: string[], itsRevision: number) =>
  ({ id: "castle", selectionId: "s1", revision: itsRevision, addedBy: "boris", assignedMembershipIds }) as TripLocationSelection;
let place: TripLocationSelection | undefined;
const placeServer = ({ method, body }: Sent) => {
  if (method === "GET") return { body: { selected: place ? [place] : [] } };
  if (place && body.revision !== undefined && body.revision !== place.revision) {
    return { status: 409, body: { error: "changed", code: "REVISION_CONFLICT" } };
  }
  place = method === "DELETE"
    ? undefined
    : selection(body.assignedMembershipIds ?? body.assigned_membership_ids, (place?.revision ?? 0) + 1);
  return { body: {} };
};
const annasChoice = (known: TripLocationSelection | undefined) =>
  ({ tripId: "trip", placeId: "castle", membershipId: "m-anna", selection: known, trip });

// The page knows an older state of the place: the choice is repeated on the current one.
answer = placeServer;
place = selection(["m-boris"], 5);
await saveOwnChoice(annasChoice(selection(["m-boris"], 1)), true);
assert.deepEqual(place?.assignedMembershipIds, ["m-boris", "m-anna"]);
await saveOwnChoice(annasChoice(selection(["m-anna"], 2)), false);
assert.deepEqual(place?.assignedMembershipIds, ["m-boris"]);

// ── Live events ──
assert.deepEqual(sectionsChangedBy({ type: "booking_updated" }), ["bookings"]);
assert.deepEqual(sectionsChangedBy({ type: "route_updated" }), ["route", "calendar"]);
assert.ok(sectionsChangedBy({ type: "activity_selections_updated" }).includes("locations"));
assert.ok(sectionsChangedBy({ type: RECONNECTED }).includes("route"));
assert.deepEqual(sectionsChangedBy({ type: "group_message" }), []);
assert.ok(changesTripCard({ type: "member_left" }) && !changesTripCard({ type: "route_updated" }));
assert.ok(changesUnreadMessages({ type: "message_restored" }) && !changesUnreadMessages({ type: "message_updated" }));
assert.ok(endsTripAccess({ type: "trip_deleted" }) && endsTripAccess({ type: "access_revoked" }));

const heard: string[] = [];
const stopListening = onTripEvent((tripId, event) => heard.push(`${tripId}:${event.type}`));
publishTripEvent("trip", { type: "route_updated" });
stopListening();
publishTripEvent("trip", { type: "route_updated" });
assert.deepEqual(heard, ["trip:route_updated"]);

// The trip pages open no connection of their own while a chat holds one.
let changes = 0;
const stopWatching = onChatConnectionChange(() => (changes += 1));
const releases = [holdTripConnection("trip"), holdTripConnection("trip")];
releases[0]!();
assert.equal(hasChatConnection("trip"), true);
releases[1]!();
assert.equal(hasChatConnection("trip"), false);
assert.equal(changes, 4);
stopWatching();

// ── The list of trips ──
useAuthStore.setState({
  user: { id: "anna", email: "anna@qa.invalid", name: "Anna" }, isAuthenticated: true, isGuest: false, isHydrated: true,
} as Partial<ReturnType<typeof useAuthStore.getState>>);
const listed = (id: string) => ({
  id, owner_id: "boris", name: id, created_at: "2026-10-01T10:00:00Z", updated_at: "2026-10-01T10:00:00Z",
  members: [], creationState: { onboardingCompleted: true, step: "placeholder", tripType: "group" },
});
const tripIds = () => useTripsStore.getState().trips.map(({ id }) => id).sort();
answer = () => ({ body: [listed("lakes"), listed("castles")] });
await useTripsStore.getState().fetchTrips();
assert.deepEqual(tripIds(), ["castles", "lakes"]);
// A trip that was deleted by its organizer leaves the list. One created during the request stays.
answer = () => {
  useTripsStore.setState((state) => ({ trips: [...state.trips, { ...state.trips[0]!, id: "new" }] }));
  return { body: [listed("lakes")] };
};
await useTripsStore.getState().fetchTrips();
assert.deepEqual(tripIds(), ["lakes", "new"]);

console.log("✅ Changes of several members in one trip verified");
