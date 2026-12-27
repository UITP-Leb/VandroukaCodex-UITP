/** Messages of the group chat and what the visitor has read. */
import { ApiError, api, getAccessToken, tryRefreshTokens } from "../../lib/apiClient";
import { hasChatConnection } from "../../lib/tripRealtime";
import { countUnreadMessages } from "../../lib/tripUnread";
import type { TripBillingAccess } from "../../types/billing";
import { getFeatureAccess } from "../../types/subscription";
import type { GroupMessage } from "../../types/trip";
import { useSubscriptionStore } from "../subscriptionStore";
import { applyLatestPage, mapApiMessage } from "./mapping";
import { getIsGuest } from "./session";
import type { TripsSlice } from "./state";

let historyRequests = 0;
/** The newest answer that is on the screen: requests overlap, and an older one must not undo it. */
const shownHistory = new Map<string, number>();
/** The last request sent before a message changed here: its answer may have been read before the change. */
const changedAfter = new Map<string, number>();

/** The newest page, and then as far back as the visitor has loaded: a change there may have been missed too. */
async function readHistory(tripId: string, shown: GroupMessage[]) {
  const read = async (page: string) => {
    const res = await api.get<{ items?: Record<string, unknown>[]; next_cursor?: string | null } | Record<string, unknown>[]>(
      `/trips/${tripId}/messages?${page}`
    );
    const items = Array.isArray(res) ? res : (res.items ?? []);
    return { messages: items.map(mapApiMessage), cursor: Array.isArray(res) ? null : (res.next_cursor ?? null) };
  };
  const shownIds = new Set(shown.map((m) => m.id));
  let { messages, cursor } = await read("limit=50");
  if (!messages.some((m) => shownIds.has(m.id))) return { messages, cursor };
  const oldest = Date.parse(shown[0].timestamp);
  while (cursor && Date.parse(messages[0].timestamp) > oldest) {
    const older = await read(`limit=100&cursor=${encodeURIComponent(cursor)}`);
    messages = [...older.messages, ...messages];
    cursor = older.cursor;
  }
  return { messages, cursor };
}

/**
 * The chat belongs to the paid plan: without it the server only refuses the request.
 * An earlier refusal is asked again, the plan may have been paid since.
 */
async function isChatRefused(tripId: string): Promise<boolean> {
  const billing = useSubscriptionStore.getState();
  const isOpen = (access?: TripBillingAccess | null) => Boolean(access && getFeatureAccess(access.tier).canAccessGroupChat);
  if (isOpen(billing.tripAccess[tripId])) return false;
  const access = await billing.loadTripAccess(tripId).catch(() => null);
  return Boolean(access) && !isOpen(access);
}

export const createChatSlice: TripsSlice<
  | "fetchGroupMessages"
  | "loadMoreGroupMessages"
  | "prependGroupMessages"
  | "markChatRead"
  | "refreshChatUnread"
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
    if (await isChatRefused(tripId)) return true;
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId ? { ...t, groupMessagesLoading: t.chatNextCursor === undefined } : t
      ),
    }));
    const request = ++historyRequests;
    const shown = get().trips.find((t) => t.id === tripId)?.groupMessages ?? [];
    const known = new Set(shown.map((m) => m.id));
    try {
      const [history, readRes] = await Promise.all([
        readHistory(tripId, shown),
        api.get<{ last_read_message_id?: string | null }>(`/trips/${tripId}/messages/read`).catch(() => ({
          last_read_message_id: null,
        })),
      ]);
      if (request < (shownHistory.get(tripId) ?? 0)) return true;
      shownHistory.set(tripId, request);
      set((state) => ({
        trips: state.trips.map((t) => {
          if (t.id !== tripId) return t;
          const changed = new Map(
            t.groupMessages.filter((m) => (changedAfter.get(m.id) ?? 0) >= request).map((m) => [m.id, m]),
          );
          const page = history.messages.map((m) => changed.get(m.id) ?? m);
          return {
            ...t,
            ...applyLatestPage(t, page, history.cursor, known),
            lastReadMessageId: readRes.last_read_message_id ?? t.lastReadMessageId,
            chatUnread: undefined,
          };
        }),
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
        t.id === tripId ? { ...t, lastReadMessageId, chatUnread: undefined } : t
      ),
    }));
    if (isGuest) return;
    try {
      await api.post(`/trips/${tripId}/messages/read`, {
        last_read_message_id: lastReadMessageId,
        // The person may leave the page at once: what they have read stays read.
      }, { keepalive: true });
    } catch (err) {
      // Without an answer the page was left or the connection is gone: the next visit marks them again.
      const report = err instanceof ApiError && err.status === 0 ? console.warn : console.error;
      report("[trips] markChatRead error:", err);
    }
    // The chat was closed meanwhile, and the messages were counted before this mark arrived.
    if (get().trips.find((t) => t.id === tripId)?.chatUnread) await get().refreshChatUnread(tripId);
  },

  refreshChatUnread: async (tripId) => {
    if (getIsGuest() || (await isChatRefused(tripId))) return;
    try {
      const { unread_count: chatUnread } = await api.get<{ unread_count?: number }>(`/trips/${tripId}/messages/read`);
      if (hasChatConnection(tripId)) return;
      set((state) => ({
        trips: state.trips.map((t) => (t.id === tripId ? { ...t, chatUnread } : t)),
      }));
    } catch (err) {
      console.warn("[trips] unread messages were not counted:", err);
    }
  },

  removeGroupMessage: (tripId, messageId) => {
    changedAfter.set(messageId, historyRequests);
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
    changedAfter.set(messageId, historyRequests);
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
    return trip.chatUnread ?? countUnreadMessages(trip.groupMessages, trip.lastReadMessageId, userId);
  },
});
