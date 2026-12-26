/** Messages of the group chat and what the visitor has read. */
import { ApiError, api, getAccessToken, tryRefreshTokens } from "../../lib/apiClient";
import { countUnreadMessages } from "../../lib/tripUnread";
import type { TripBillingAccess } from "../../types/billing";
import { getFeatureAccess } from "../../types/subscription";
import { useSubscriptionStore } from "../subscriptionStore";
import { applyLatestPage, mapApiMessage } from "./mapping";
import { getIsGuest } from "./session";
import type { TripsSlice } from "./state";

let historyRequests = 0;
/** The newest answer that is on the screen: requests overlap, and an older one must not undo it. */
const shownHistory = new Map<string, number>();

export const createChatSlice: TripsSlice<
  | "fetchGroupMessages"
  | "loadMoreGroupMessages"
  | "prependGroupMessages"
  | "markChatRead"
  | "removeGroupMessage"
  | "addGroupMessage"
  | "updateGroupMessage"
  | "selectTripUnreadCount"
> = (set, get) => ({
  fetchGroupMessages: async (tripId) => {
    const isGuest = getIsGuest();
    if (isGuest) return true;
    // Холодная перезагрузка дашборда поездки: persisted isAuthenticated=true,
    // но модульный access-токен в apiClient ещё не восстановлен initializeAuth.
    // Без этого фетч уйдёт без Authorization, упадёт на 401 и сообщения Алеси
    // не подтянутся. Принудительно дёргаем refresh-флоу, если токена нет.
    if (!getAccessToken()) {
      try { await tryRefreshTokens(); } catch { /* ignore — основной api.get сам попытается */ }
    }
    // The chat belongs to the paid plan: without it the server only refuses the request.
    // An earlier refusal is asked again, the plan may have been paid since.
    const billing = useSubscriptionStore.getState();
    const isOpen = (access?: TripBillingAccess | null) => Boolean(access && getFeatureAccess(access.tier).canAccessGroupChat);
    if (!isOpen(billing.tripAccess[tripId])) {
      const access = await billing.loadTripAccess(tripId).catch(() => null);
      if (access && !isOpen(access)) return true;
    }
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId ? { ...t, groupMessagesLoading: t.chatNextCursor === undefined } : t
      ),
    }));
    const request = ++historyRequests;
    const known = new Set(get().trips.find((t) => t.id === tripId)?.groupMessages.map((m) => m.id));
    try {
      const [res, readRes] = await Promise.all([
        api.get<{ items?: Record<string, unknown>[]; next_cursor?: string | null } | Record<string, unknown>[]>(
          `/trips/${tripId}/messages?limit=50`
        ),
        api.get<{ last_read_message_id?: string | null }>(`/trips/${tripId}/messages/read`).catch(() => ({
          last_read_message_id: null,
        })),
      ]);
      if (request < (shownHistory.get(tripId) ?? 0)) return true;
      shownHistory.set(tripId, request);
      const msgs = Array.isArray(res) ? res : (res.items ?? []);
      const mapped = msgs.map((m) => mapApiMessage(m as Record<string, unknown>));
      const nextCursor = Array.isArray(res) ? null : (res.next_cursor ?? null);
      set((state) => ({
        trips: state.trips.map((t) =>
          t.id === tripId
            ? {
                ...t,
                ...applyLatestPage(t, mapped, nextCursor, known),
                lastReadMessageId: readRes.last_read_message_id ?? t.lastReadMessageId,
              }
            : t
        ),
      }));
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return true;
      console.error("[trips] fetchGroupMessages error:", err);
      return err instanceof ApiError && err.status >= 400 && err.status < 500;
    } finally {
      set((state) => ({
        trips: state.trips.map((t) =>
          t.id === tripId ? { ...t, groupMessagesLoading: false } : t
        ),
      }));
    }
  },

  loadMoreGroupMessages: async (tripId) => {
    const isGuest = getIsGuest();
    if (isGuest) return false;
    const trip = get().trips.find((t) => t.id === tripId);
    if (!trip?.chatHasMore || !trip.chatNextCursor) return false;
    try {
      const res = await api.get<{ items?: Record<string, unknown>[]; next_cursor?: string | null }>(
        `/trips/${tripId}/messages?limit=50&cursor=${encodeURIComponent(trip.chatNextCursor)}`
      );
      const msgs = res.items ?? [];
      const mapped = msgs.map((m) => mapApiMessage(m as Record<string, unknown>));
      get().prependGroupMessages(tripId, mapped, res.next_cursor ?? null);
      return mapped.length > 0;
    } catch (err) {
      console.error("[trips] loadMoreGroupMessages error:", err);
      return false;
    }
  },

  prependGroupMessages: (tripId, messages, nextCursor) => {
    set((state) => ({
      trips: state.trips.map((t) => {
        if (t.id !== tripId) return t;
        const existingIds = new Set(t.groupMessages.map((m) => m.id));
        const fresh = messages.filter((m) => !existingIds.has(m.id));
        return {
          ...t,
          groupMessages: [...fresh, ...t.groupMessages],
          chatNextCursor: nextCursor,
          chatHasMore: Boolean(nextCursor),
        };
      }),
    }));
  },

  markChatRead: async (tripId, lastReadMessageId) => {
    const isGuest = getIsGuest();
    if (get().trips.find((t) => t.id === tripId)?.lastReadMessageId === lastReadMessageId) return;
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId ? { ...t, lastReadMessageId } : t
      ),
    }));
    if (isGuest) return;
    try {
      await api.post(`/trips/${tripId}/messages/read`, {
        last_read_message_id: lastReadMessageId,
      });
    } catch (err) {
      console.error("[trips] markChatRead error:", err);
    }
  },

  removeGroupMessage: (tripId, messageId) => {
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId
          ? {
              ...t,
              groupMessages: t.groupMessages.map((m) =>
                m.id === messageId
                  ? { ...m, text: "", type: "system" as const, deleted: true }
                  : m
              ),
            }
          : t
      ),
    }));
  },

  addGroupMessage: (tripId, message) => {
    set((state) => ({
      trips: state.trips.map((t) => {
        if (t.id !== tripId) return t;
        // Deduplicate by id — prevents double-add when both REST response and WS
        // broadcast deliver the same message for the sender.
        if (t.groupMessages.some((m) => m.id === message.id)) return t;
        return { ...t, groupMessages: [...t.groupMessages, message], updatedAt: new Date().toISOString() };
      }),
    }));
  },

  updateGroupMessage: (tripId, messageId, updates) => {
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId
          ? {
              ...t,
              groupMessages: t.groupMessages.map((m) =>
                m.id === messageId ? { ...m, ...updates } : m
              ),
            }
          : t
      ),
    }));
  },

  selectTripUnreadCount: (tripId, userId) => {
    const trip = get().trips.find((t) => t.id === tripId);
    if (!trip) return 0;
    return countUnreadMessages(trip.groupMessages, trip.lastReadMessageId, userId);
  },
});
