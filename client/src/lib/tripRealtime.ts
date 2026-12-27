/**
 * Live events of an open trip. One tab keeps one connection per trip: the chat's own, or the one of
 * the trip pages while no chat is open. Whoever receives an event publishes it here.
 */
export type TripLiveEvent = { type: string; [key: string]: unknown };

const eventListeners = new Set<(tripId: string, event: TripLiveEvent) => void>();
const chatConnections = new Map<string, number>();
const connectionListeners = new Set<() => void>();

export function publishTripEvent(tripId: string, event: TripLiveEvent): void {
  for (const listener of [...eventListeners]) listener(tripId, event);
}

export function onTripEvent(listener: (tripId: string, event: TripLiveEvent) => void): () => void {
  eventListeners.add(listener);
  return () => {
    eventListeners.delete(listener);
  };
}

/** Called by an open chat: its connection serves the whole trip until the returned function is called. */
export function holdTripConnection(tripId: string): () => void {
  chatConnections.set(tripId, (chatConnections.get(tripId) ?? 0) + 1);
  for (const listener of [...connectionListeners]) listener();
  return () => {
    chatConnections.set(tripId, (chatConnections.get(tripId) ?? 1) - 1);
    for (const listener of [...connectionListeners]) listener();
  };
}

export function hasChatConnection(tripId: string): boolean {
  return (chatConnections.get(tripId) ?? 0) > 0;
}

export function onChatConnectionChange(listener: () => void): () => void {
  connectionListeners.add(listener);
  return () => {
    connectionListeners.delete(listener);
  };
}

export type TripSection = "route" | "calendar" | "locations" | "budget" | "bookings" | "participant-transport";

const ALL_SECTIONS: TripSection[] = ["route", "calendar", "locations", "budget", "bookings", "participant-transport"];

/** Published by whoever reconnects: the events of the pause are lost. */
export const RECONNECTED = "reconnected";

const SECTIONS_BY_EVENT: Record<string, TripSection[]> = {
  [RECONNECTED]: ALL_SECTIONS,
  route_updated: ["route", "calendar"],
  calendar_updated: ["calendar"],
  budget_updated: ["budget", "bookings"],
  booking_updated: ["bookings"],
  activity_selections_updated: ["locations", "route", "calendar", "budget"],
  participant_transport_updated: ["participant-transport", "budget"],
  member_joined: ["budget", "participant-transport"],
  member_left: ["budget", "participant-transport"],
  member_removed: ["budget", "participant-transport"],
};

/** Parts of the trip that a page has to load again after an event. */
export function sectionsChangedBy(event: TripLiveEvent): TripSection[] {
  return SECTIONS_BY_EVENT[event.type] ?? [];
}

const TRIP_CARD_EVENTS = new Set([
  RECONNECTED,
  "trip_updated",
  "member_joined",
  "member_left",
  "member_removed",
  "group_status_changed",
  "group_invites_updated",
]);

/** Name, dates, members, invitations: they belong to the trip itself. */
export function changesTripCard(event: TripLiveEvent): boolean {
  return TRIP_CARD_EVENTS.has(event.type);
}

const UNREAD_EVENTS = new Set([RECONNECTED, "new_message", "message_deleted", "message_restored"]);

/** The number of unread messages may be another one now. */
export function changesUnreadMessages(event: TripLiveEvent): boolean {
  return UNREAD_EVENTS.has(event.type);
}

/** The trip was deleted or this person is no longer in it. */
export function endsTripAccess(event: TripLiveEvent): boolean {
  return event.type === "trip_deleted" || event.type === "access_revoked";
}
