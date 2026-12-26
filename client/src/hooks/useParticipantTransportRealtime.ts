"use client";

import { useEffect, useRef } from "react";
import { getPublicWsUrl } from "@/lib/backendUrl";
import { getSocketToken } from "@/lib/socketToken";
import { useAuthStore } from "@/store/authStore";

export function useParticipantTransportRealtime(
  tripId: string | null,
  onUpdate: () => void
) {
  const isHydrated = useAuthStore((state) => state.isHydrated);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isGuest = useAuthStore((state) => state.isGuest);

  // The callback changes with every render of the page, the connection must not.
  const onUpdateRef = useRef(onUpdate);
  useEffect(() => { onUpdateRef.current = onUpdate; }, [onUpdate]);

  useEffect(() => {
    if (!tripId || !isHydrated || !isAuthenticated || isGuest) return;
    let cancelled = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    let isOpening = false;
    let refused = false;
    let interrupted = false;

    const scheduleReconnect = () => {
      if (cancelled || reconnectTimer) return;
      const delay = Math.min(12_000, 1_500 * 2 ** attempts);
      attempts += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, delay);
    };

    const connect = async () => {
      if (cancelled || isOpening || socket) return;
      isOpening = true;
      const token = await getSocketToken(refused);
      isOpening = false;
      if (!token || cancelled) return;
      socket = new WebSocket(
        `${getPublicWsUrl()}?token=${encodeURIComponent(token)}&tripId=${encodeURIComponent(tripId)}`
      );
      // Until it opens, the server may have refused it.
      refused = true;
      socket.onopen = () => {
        attempts = 0;
        refused = false;
        if (interrupted) onUpdateRef.current();
        interrupted = false;
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data) as { type?: string };
          if (message.type === "participant_transport_updated") onUpdateRef.current();
        } catch {
          // Ignore unrelated malformed frames; normal API refetch remains available.
        }
      };
      socket.onclose = (event) => {
        socket = null;
        interrupted = true;
        if (event.code !== 1000 && event.code !== 4001 && event.code !== 4003) scheduleReconnect();
      };
      socket.onerror = () => socket?.close();
    };

    // Back online or back on the page: do not wait for the pause to end.
    const wakeUp = () => {
      if (document.visibilityState !== "visible") return;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      attempts = 0;
      void connect();
    };
    window.addEventListener("online", wakeUp);
    window.addEventListener("focus", wakeUp);
    document.addEventListener("visibilitychange", wakeUp);

    void connect();
    return () => {
      cancelled = true;
      window.removeEventListener("online", wakeUp);
      window.removeEventListener("focus", wakeUp);
      document.removeEventListener("visibilitychange", wakeUp);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close(1000, "Participant transport listener closed");
    };
  }, [isAuthenticated, isGuest, isHydrated, tripId]);
}
