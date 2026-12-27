"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getPublicWsUrl } from "@/lib/backendUrl";
import { getSocketToken } from "@/lib/socketToken";
import { invalidateTripSections } from "@/lib/tripQueryKeys";
import {
  RECONNECTED,
  changesTripCard,
  changesUnreadMessages,
  endsTripAccess,
  hasChatConnection,
  onChatConnectionChange,
  onTripEvent,
  publishTripEvent,
  sectionsChangedBy,
} from "@/lib/tripRealtime";
import { useAuthStore } from "@/store/authStore";
import { useTripsStore } from "@/store/tripsStore";
import { LEAVE_MS, leaveEndedTrip } from "@/lib/endedTrip";

const PING_MS = 30_000;
/** One change on the server sends several events: the page answers them with one round of requests. */
const COLLECT_MS = 150;

/** Keeps every page of an open trip up to date with the changes of other members. */
export function useTripRealtime(tripId: string): void {
  const queryClient = useQueryClient();
  const isHydrated = useAuthStore((state) => state.isHydrated);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isGuest = useAuthStore((state) => state.isGuest);
  const isEnabled = Boolean(tripId) && isHydrated && isAuthenticated && !isGuest;
  const isServedByChat = useSyncExternalStore(
    onChatConnectionChange,
    () => hasChatConnection(tripId),
    () => false,
  );
  const wasConnectedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isEnabled) return;
    const sections = new Set<string>();
    let isCardOutdated = false;
    let isUnreadOutdated = false;
    let collectTimer: ReturnType<typeof setTimeout> | undefined;
    let leaveTimer: ReturnType<typeof setTimeout> | undefined;

    const refresh = () => {
      collectTimer = undefined;
      if (sections.size > 0) void invalidateTripSections(queryClient, tripId, sections);
      if (isCardOutdated) void useTripsStore.getState().syncTrip(tripId);
      if (isUnreadOutdated) void useTripsStore.getState().refreshChatUnread(tripId);
      sections.clear();
      isCardOutdated = false;
      isUnreadOutdated = false;
    };

    const unsubscribe = onTripEvent((eventTripId, event) => {
      if (eventTripId !== tripId) return;
      for (const section of sectionsChangedBy(event)) sections.add(section);
      // An open chat follows the trip itself, also on pages without this hook.
      if (!hasChatConnection(tripId)) {
        isCardOutdated ||= changesTripCard(event);
        isUnreadOutdated ||= changesUnreadMessages(event);
        if (endsTripAccess(event)) leaveTimer ??= setTimeout(() => void leaveEndedTrip(tripId), LEAVE_MS);
      }
      if (sections.size > 0 || isCardOutdated || isUnreadOutdated) collectTimer ??= setTimeout(refresh, COLLECT_MS);
    });

    return () => {
      unsubscribe();
      clearTimeout(collectTimer);
      clearTimeout(leaveTimer);
    };
  }, [isEnabled, queryClient, tripId]);

  useEffect(() => {
    // Between the end of the chat's connection and the start of this one an event may get lost.
    if (isServedByChat) wasConnectedRef.current = tripId;
    if (!isEnabled || isServedByChat) return;
    void useTripsStore.getState().refreshChatUnread(tripId);
    let isClosed = false;
    let isOpening = false;
    let wasRefused = false;
    let attempts = 0;
    let socket: WebSocket | null = null;
    let unansweredPing: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    const scheduleReconnect = () => {
      if (isClosed || reconnectTimer) return;
      const delay = Math.min(12_000, 1_500 * 2 ** attempts);
      attempts += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        void connect();
      }, delay);
    };

    const connect = async () => {
      if (isClosed || isOpening || socket) return;
      isOpening = true;
      const token = await getSocketToken(wasRefused);
      isOpening = false;
      if (isClosed) return;
      if (!token) return scheduleReconnect();
      const opened = new WebSocket(
        `${getPublicWsUrl()}?token=${encodeURIComponent(token)}&tripId=${encodeURIComponent(tripId)}`,
      );
      socket = opened;
      // Until it opens, the server may have refused it.
      wasRefused = true;
      opened.onopen = () => {
        attempts = 0;
        wasRefused = false;
        if (wasConnectedRef.current === tripId) publishTripEvent(tripId, { type: RECONNECTED });
        wasConnectedRef.current = tripId;
      };
      opened.onmessage = (message) => {
        unansweredPing = null;
        try {
          publishTripEvent(tripId, JSON.parse(message.data));
        } catch (error) {
          console.warn("[trip] live event was not handled:", error);
        }
      };
      opened.onclose = (event) => {
        if (socket !== opened) return;
        socket = null;
        // Refused: the trip may have ended for this person while the connection was down.
        if (wasRefused) void leaveEndedTrip(tripId);
        // Closed on purpose, or this person may not listen here: trying again changes nothing.
        if (event.code !== 1000 && event.code !== 4001 && event.code !== 4003) scheduleReconnect();
      };
      opened.onerror = () => opened.close();
    };

    // After sleep or a change of network a dead connection can look open for many minutes.
    const pingTimer = setInterval(() => {
      if (socket?.readyState !== WebSocket.OPEN) return;
      if (unansweredPing === socket) {
        const dead = socket;
        socket = null;
        dead.close();
        scheduleReconnect();
        return;
      }
      unansweredPing = socket;
      socket.send(JSON.stringify({ type: "ping" }));
    }, PING_MS);

    // Back online or back on the page: do not wait for the pause to end.
    const wakeUp = () => {
      if (document.visibilityState !== "visible" || socket) return;
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      attempts = 0;
      void connect();
    };
    window.addEventListener("online", wakeUp);
    window.addEventListener("focus", wakeUp);
    document.addEventListener("visibilitychange", wakeUp);

    void connect();
    return () => {
      isClosed = true;
      window.removeEventListener("online", wakeUp);
      window.removeEventListener("focus", wakeUp);
      document.removeEventListener("visibilitychange", wakeUp);
      clearTimeout(reconnectTimer);
      clearInterval(pingTimer);
      socket?.close(1000, "Trip closed");
    };
  }, [isEnabled, isServedByChat, tripId]);
}
