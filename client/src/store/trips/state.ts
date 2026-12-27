import type { StoreApi } from "zustand";
import type { TravelRoute } from "../../lib/ai";
import type { GroupMessage, LiveLocation, MemberPreferences, Trip, TripBooking, TripTask } from "../../types/trip";
import type { TripCreationState } from "../../types/tripCreationState";

export type TripSyncResult = "synced" | "missing" | "failed";

export interface TripsState {
  trips: Trip[];
  activeTrip: string | null;
  isLoading: boolean;
  /** The last request for the list got no answer: an empty list then does not mean that there are no trips. */
  loadFailed: boolean;

  // Sync with backend
  fetchTrips: () => Promise<void>;
  /** Loads one trip, also one the list has not brought yet. "missing": deleted or closed to this person. */
  syncTrip: (tripId: string) => Promise<TripSyncResult>;

  setCreationState: (tripId: string, state: TripCreationState) => void;
  patchCreationState: (tripId: string, partial: Partial<TripCreationState>) => Promise<TripCreationState>;

  // Local + remote actions
  createTrip: (name: string, description?: string) => Promise<string>;
  deleteTrip: (tripId: string) => Promise<void>;
  setActiveTrip: (tripId: string) => void;
  updateTrip: (tripId: string, updates: Partial<Trip>) => Promise<void>;

  // AI Chat (local only — AI stays in Next.js)
  setRoute: (tripId: string, route: TravelRoute | null) => void;

  // Group Chat
  addGroupMessage: (tripId: string, message: GroupMessage) => void;
  updateGroupMessage: (tripId: string, messageId: string, updates: Partial<GroupMessage>) => void;
  /** `false` when it is worth trying again: the server did not answer. */
  fetchGroupMessages: (tripId: string) => Promise<boolean>;
  loadMoreGroupMessages: (tripId: string) => Promise<boolean>;
  markChatRead: (tripId: string, lastReadMessageId: string) => Promise<void>;
  /** Asks the server how many messages are unread; an open chat counts them itself. */
  refreshChatUnread: (tripId: string) => Promise<void>;
  removeGroupMessage: (tripId: string, messageId: string) => void;
  prependGroupMessages: (tripId: string, messages: GroupMessage[], nextCursor: string | null) => void;

  // Members
  removeMember: (tripId: string, memberId: string) => Promise<void>;
  removePendingInvite: (tripId: string, inviteIdOrEmail: string) => Promise<void>;
  /** Throws `InviteDeliveryError` when some of the people were not invited. `resend` repeats sent invitations. */
  sendInvites: (tripId: string, emails: string[], options?: { resend?: boolean }) => Promise<void>;
  createInviteLink: (tripId: string) => Promise<{ id: string; url: string }>;

  // Route & Budget (local)
  setRoutePoints: (tripId: string, points: Trip["routePoints"]) => void;
  updateBudget: (tripId: string, budget: number) => void;

  // Bookings: saved on the server first, except for guests. A failure is thrown to the caller.
  fetchBookings: (tripId: string) => Promise<void>;
  addBooking: (tripId: string, booking: TripBooking) => Promise<void>;
  updateBooking: (tripId: string, bookingId: string, updates: Partial<TripBooking>) => Promise<void>;
  removeBooking: (tripId: string, bookingId: string) => Promise<void>;

  // Tasks (shared checklist)
  fetchTasks: (tripId: string) => Promise<void>;
  addTask: (tripId: string, task: TripTask) => void;
  updateTask: (tripId: string, taskId: string, updates: Partial<TripTask>) => void;
  removeTask: (tripId: string, taskId: string) => void;

  // Member preferences
  updateMemberPreferences: (tripId: string, memberId: string, preferences: MemberPreferences) => Promise<void>;

  // Live locations (WS-only, not persisted)
  setLiveLocation: (tripId: string, loc: LiveLocation) => void;
  removeLiveLocation: (tripId: string, userId: string) => void;
  setLiveLocations: (tripId: string, locs: LiveLocation[]) => void;

  // Getters
  getTripById: (tripId: string) => Trip | null;
  selectTripUnreadCount: (tripId: string, userId: string | undefined) => number;

  /** Drop stale local/mock trips after auth — server is source of truth. */
  clearAuthTrips: () => void;
}

/** One group of the store's actions; tripsStore.ts puts the groups together. */
export type TripsSlice<Action extends keyof TripsState> = (
  set: StoreApi<TripsState>["setState"],
  get: StoreApi<TripsState>["getState"],
) => Pick<TripsState, Action>;
