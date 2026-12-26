"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { getAccessToken, tryRefreshTokens } from "../lib/apiClient";
import { useTripsStore, type TripTask } from "../store/tripsStore";
import { useAuthStore } from "../store/authStore";
import { api } from "../lib/apiClient";
import { ALESYA_ID } from "../lib/alesyaMentions";
import { getSocketToken } from "../lib/socketToken";
import { playMessageSound } from "../lib/sound";

import { getPublicWsUrl } from "../lib/backendUrl";

function getWsUrl(): string {
  return getPublicWsUrl();
}

interface OnlineUser {
  userId: string;
  userName: string;
}

interface TypingUser {
  userId: string;
  userName: string;
}

export type ConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline";

const BACKOFF_SCHEDULE_MS = [1500, 3000, 5000, 8000, 12000, 15000];

/** Alesya answers sooner; after that the end of her answer got lost with the connection of the person who asked. */
const ALESYA_TYPING_LIMIT_MS = 90_000;

function nextBackoffDelay(attempt: number): number {
  const base = BACKOFF_SCHEDULE_MS[Math.min(attempt, BACKOFF_SCHEDULE_MS.length - 1)];
  // small jitter so multiple tabs don't sync up
  return base + Math.round((Math.random() - 0.5) * 400);
}

function mapTaskRow(r: any): TripTask {
  return {
    id: r.id,
    tripId: r.trip_id,
    title: r.title,
    description: r.description ?? "",
    assigneeId: r.assignee_id ?? null,
    assigneeName: r.assignee_name ?? null,
    createdBy: r.created_by,
    completed: r.completed,
    completedAt: r.completed_at ?? null,
    completedBy: r.completed_by ?? null,
    position: r.position ?? 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function useGroupChat(tripId: string | null, currentUserId: string) {
  const ws = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tripIdRef = useRef(tripId);
  const currentUserIdRef = useRef(currentUserId);
  const attemptsRef = useRef(0);
  /** Grows with every opened and closed chat: work of an earlier one must not touch the present one. */
  const sessionRef = useRef(0);
  const openingRef = useRef(0);
  const refusedRef = useRef(false);
  const interruptedRef = useRef(false);
  const unansweredPingRef = useRef<WebSocket | null>(null);
  const alesyaTypingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [onlineUsers, setOnlineUsers] = useState<OnlineUser[]>([]);
  const [typingUsers, setTypingUsers] = useState<TypingUser[]>([]);
  const [connectionState, setConnectionState] = useState<ConnectionState>("idle");

  const isHydrated = useAuthStore((s) => s.isHydrated);
  const isGuest = useAuthStore((s) => s.isGuest);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  useEffect(() => { tripIdRef.current = tripId; }, [tripId]);
  useEffect(() => { currentUserIdRef.current = currentUserId; }, [currentUserId]);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
  }, []);

  const scheduleReconnect = useCallback(() => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setConnectionState("offline");
      return;
    }
    clearReconnectTimer();
    const delay = nextBackoffDelay(attemptsRef.current);
    attemptsRef.current += 1;
    setConnectionState("reconnecting");
    reconnectTimer.current = setTimeout(() => {
      reconnectTimer.current = null;
      void connect();
    }, delay);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearReconnectTimer]);

  /**
   * Reads what the server announced while nobody was listening. The history loaded before the first
   * connection opened may lack a message too: it was sent when this browser was not in the room yet.
   */
  const catchUp = useCallback(async (currentTripId: string) => {
    const session = sessionRef.current;
    const store = useTripsStore.getState();
    if (interruptedRef.current) {
      void store.fetchTasks(currentTripId);
      void store.syncTrip(currentTripId);
    }
    interruptedRef.current = false;
    const loaded = await store.fetchGroupMessages(currentTripId);
    // The server may still be starting: the next ping tries again.
    if (!loaded && session === sessionRef.current) interruptedRef.current = true;
  }, []);

  const connect = useCallback(async () => {
    const currentTripId = tripIdRef.current;
    const session = sessionRef.current;
    if (!currentTripId || openingRef.current === session) return;

    if (ws.current) {
      // Focus/visibility/auth hydration can all call connect() almost at once.
      // Closing a CONNECTING socket here produces the browser warning
      // "WebSocket is closed before the connection is established" and causes
      // avoidable reconnect churn. Reuse the in-flight/open socket instead.
      if (ws.current.readyState === WebSocket.CONNECTING || ws.current.readyState === WebSocket.OPEN) return;
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setConnectionState("offline");
      return;
    }

    setConnectionState((prev) => (prev === "connected" ? "connecting" : prev === "idle" ? "connecting" : prev));

    openingRef.current = session;
    const token = await getSocketToken(refusedRef.current);
    if (session !== sessionRef.current) return;
    openingRef.current = 0;
    if (!token) {
      setConnectionState("idle");
      return;
    }

    const url = `${getWsUrl()}?token=${encodeURIComponent(token)}&tripId=${encodeURIComponent(currentTripId)}`;
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (err) {
      console.warn("[WS] constructor threw:", err);
      scheduleReconnect();
      return;
    }
    ws.current = socket;
    // Until it opens, the server may have refused it.
    refusedRef.current = true;

    // A closed or replaced socket still reports its last events: they belong to nobody.
    socket.onopen = () => {
      if (ws.current !== socket) return;
      attemptsRef.current = 0;
      refusedRef.current = false;
      setConnectionState("connected");
      setTypingUsers([]);
      void catchUp(currentTripId);
    };

    socket.onmessage = (event) => {
      if (ws.current !== socket) return;
      unansweredPingRef.current = null;
      try {
        const msg = JSON.parse(event.data);
        const uid = currentUserIdRef.current;
        const tid = currentTripId;
        const store = useTripsStore.getState();

        switch (msg.type) {
          case "online_users":
            setOnlineUsers(msg.users);
            break;
          case "user_online":
            setOnlineUsers((prev) => {
              if (prev.find((u) => u.userId === msg.userId)) return prev;
              return [...prev, { userId: msg.userId, userName: msg.userName }];
            });
            break;
          case "user_offline":
            setOnlineUsers((prev) => prev.filter((u) => u.userId !== msg.userId));
            setTypingUsers((prev) => prev.filter((u) => u.userId !== msg.userId));
            store.removeLiveLocation(tid, msg.userId);
            break;
          case "typing":
            if (msg.userId !== uid) {
              setTypingUsers((prev) => {
                if (prev.find((u) => u.userId === msg.userId)) return prev;
                return [...prev, { userId: msg.userId, userName: msg.userName }];
              });
            }
            break;
          case "stop_typing":
            setTypingUsers((prev) => prev.filter((u) => u.userId !== msg.userId));
            break;
          case "ai_typing":
            if (alesyaTypingTimer.current) clearTimeout(alesyaTypingTimer.current);
            alesyaTypingTimer.current = setTimeout(
              () => setTypingUsers((prev) => prev.filter((u) => u.userId !== (msg.userId ?? ALESYA_ID))),
              ALESYA_TYPING_LIMIT_MS,
            );
            setTypingUsers((prev) => {
              const aiId = msg.userId ?? ALESYA_ID;
              if (prev.find((u) => u.userId === aiId)) return prev;
              return [...prev, { userId: aiId, userName: msg.userName ?? "Алеся" }];
            });
            break;
          case "ai_stop_typing":
            setTypingUsers((prev) => prev.filter((u) => u.userId !== (msg.userId ?? ALESYA_ID)));
            break;
          case "new_message":
            if (tid && msg.message) {
              const senderId = msg.message.user_id;
              if (senderId && senderId !== uid && senderId !== ALESYA_ID) {
                const inChat = document.body.dataset.chatFocused === "true";
                const tabHidden = document.visibilityState !== "visible";
                if (!inChat || tabHidden) playMessageSound();
              }
              store.addGroupMessage(tid, {
                id: msg.message.id,
                userId: msg.message.user_id,
                text: msg.message.text,
                timestamp: msg.message.created_at,
                type: msg.message.type ?? "user",
                authorRole: msg.message.author_role,
                replyTo: msg.message.reply_to,
                reactions: msg.message.reactions ?? [],
                poll: msg.message.poll ?? undefined,
                userName: msg.message.user_name,
                userAvatar: msg.message.user_avatar,
                attachments: msg.message.attachments ?? undefined,
              });
            }
            break;
          case "message_deleted":
            if (tid && msg.messageId) {
              store.removeGroupMessage(tid, msg.messageId);
            }
            break;
          case "message_updated":
            if (tid && msg.message) {
              store.updateGroupMessage(tid, msg.message.id, {
                text: msg.message.text,
                editedAt: msg.message.edited_at ?? undefined,
              });
            }
            break;
          case "reaction_updated":
            if (tid && msg.messageId) {
              store.updateGroupMessage(tid, msg.messageId, { reactions: msg.reactions ?? [] });
            }
            break;
          case "poll_voted":
            if (tid && msg.messageId && msg.poll) {
              store.updateGroupMessage(tid, msg.messageId, { poll: msg.poll });
            }
            break;
          case "location_update":
            if (tid && msg.userId && typeof msg.lat === "number" && typeof msg.lng === "number") {
              store.setLiveLocation(tid, {
                userId: msg.userId,
                userName: msg.userName ?? "",
                lat: msg.lat,
                lng: msg.lng,
                at: msg.at ?? Date.now(),
              });
            }
            break;
          case "location_off":
            if (tid && msg.userId) {
              store.removeLiveLocation(tid, msg.userId);
            }
            break;
          case "locations_snapshot":
            if (tid && Array.isArray(msg.locations)) {
              store.setLiveLocations(tid, msg.locations);
            }
            break;
          case "task_created":
            if (tid && msg.task) store.addTask(tid, mapTaskRow(msg.task));
            break;
          case "task_updated":
            if (tid && msg.task) store.updateTask(tid, msg.task.id, mapTaskRow(msg.task));
            break;
          case "task_deleted":
            if (tid && msg.taskId) store.removeTask(tid, msg.taskId);
            break;
          case "creation_state_updated":
            if (tid && msg.creationState) {
              store.setCreationState(tid, msg.creationState);
            }
            break;
          case "member_joined":
          case "member_left":
          case "member_removed":
          case "route_updated":
            if (msg.type === "route_updated" && tid && typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("trip-route-updated", { detail: { tripId: tid } })
              );
            }
            if (tid) {
              store.syncTrip(tid).catch((err) =>
                console.error("[WS] syncTrip after member/route event:", err)
              );
            }
            break;
          case "calendar_updated":
            if (tid && typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("trip-calendar-updated", { detail: { tripId: tid } })
              );
            }
            break;
          case "budget_updated":
            if (tid && typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("trip-budget-updated", { detail: { tripId: tid } }));
            }
            break;
          case "activity_selections_updated":
            if (tid && typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("trip-route-updated", { detail: { tripId: tid } }));
              window.dispatchEvent(new CustomEvent("trip-calendar-updated", { detail: { tripId: tid } }));
              window.dispatchEvent(new CustomEvent("trip-budget-updated", { detail: { tripId: tid } }));
            }
            if (tid) {
              store.syncTrip(tid).catch((err) =>
                console.error("[WS] syncTrip after activity selection event:", err)
              );
            }
            break;
          case "participant_transport_updated":
            if (tid && typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("trip-participant-transport-updated", { detail: { tripId: tid } })
              );
            }
            break;
          case "pong":
            break;
        }
      } catch (err) {
        console.error("[WS] Parse error:", err);
      }
    };

    socket.onclose = (event) => {
      if (ws.current !== socket) return;
      ws.current = null;
      interruptedRef.current = true;
      // 1000 = normal closure (we initiated), 4001 = auth, 4003 = forbidden — do not retry
      if (event.code === 1000 || event.code === 4001 || event.code === 4003) {
        setConnectionState("idle");
        return;
      }
      scheduleReconnect();
    };

    socket.onerror = () => {
      try { socket.close(); } catch {}
    };
  }, [catchUp, scheduleReconnect]);

  useEffect(() => {
    if (!isHydrated || !tripId || isGuest || !isAuthenticated) {
      setConnectionState("idle");
      return;
    }

    const session = ++sessionRef.current;
    const hasLeft = () => session !== sessionRef.current;
    attemptsRef.current = 0;
    refusedRef.current = false;
    interruptedRef.current = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const startChat = (attempt = 0) => {
      if (hasLeft()) return;
      const token = getAccessToken();
      if (!token) {
        // На холодной перезагрузке access-токен в apiClient ещё не восстановлен,
        // а initializeAuth уже мог завершиться неудачей по таймауту 1.2с. Пробуем
        // явно дернуть refresh — иначе можно простаивать 9 секунд и не получить
        // сообщения Алеси.
        if (attempt === 0) {
          void tryRefreshTokens()
            .catch(() => false)
            .then(() => {
              if (hasLeft()) return;
              if (getAccessToken()) {
                startChat(attempt + 1);
              } else if (attempt + 1 < 30) {
                retryTimer = setTimeout(() => startChat(attempt + 1), 300);
              }
            });
        } else if (attempt < 30) {
          retryTimer = setTimeout(() => startChat(attempt + 1), 300);
        }
        return;
      }
      void useTripsStore.getState().fetchGroupMessages(tripId);
      void useTripsStore.getState().fetchTasks(tripId);
      void connect();
    };

    startChat();

    // After sleep or a change of network a dead connection can look open for many minutes.
    const dropSocket = () => {
      const socket = ws.current;
      ws.current = null;
      interruptedRef.current = true;
      try { socket?.close(); } catch {}
    };

    const pingInterval = setInterval(() => {
      const socket = ws.current;
      if (socket?.readyState !== WebSocket.OPEN) return;
      if (unansweredPingRef.current === socket) {
        dropSocket();
        scheduleReconnect();
        return;
      }
      unansweredPingRef.current = socket;
      socket.send(JSON.stringify({ type: "ping" }));
      if (interruptedRef.current) void catchUp(tripId);
    }, 30000);

    const wakeUp = () => {
      if (ws.current?.readyState === WebSocket.OPEN) return;
      // Force immediate retry — bypass current backoff timer
      clearReconnectTimer();
      attemptsRef.current = 0;
      void connect();
    };

    const handleOnline = () => wakeUp();
    const handleVisibility = () => {
      if (document.visibilityState === "visible") wakeUp();
    };
    const handleOffline = () => {
      clearReconnectTimer();
      dropSocket();
      setConnectionState("offline");
    };
    const handleFocus = () => wakeUp();

    if (typeof window !== "undefined") {
      window.addEventListener("online", handleOnline);
      window.addEventListener("offline", handleOffline);
      window.addEventListener("focus", handleFocus);
      document.addEventListener("visibilitychange", handleVisibility);
    }

    return () => {
      sessionRef.current += 1;
      if (alesyaTypingTimer.current) clearTimeout(alesyaTypingTimer.current);
      if (retryTimer) clearTimeout(retryTimer);
      clearInterval(pingInterval);
      clearReconnectTimer();
      if (typeof window !== "undefined") {
        window.removeEventListener("online", handleOnline);
        window.removeEventListener("offline", handleOffline);
        window.removeEventListener("focus", handleFocus);
        document.removeEventListener("visibilitychange", handleVisibility);
      }
      const socket = ws.current;
      ws.current = null;
      try { socket?.close(1000, "Component unmounted"); } catch {}
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripId, isHydrated, isGuest, isAuthenticated]);

  const sendTyping = useCallback(() => {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ type: "typing", tripId: tripIdRef.current }));
    }
  }, []);

  const sendStopTyping = useCallback(() => {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ type: "stop_typing", tripId: tripIdRef.current }));
    }
  }, []);

  const sendAiTyping = useCallback(() => {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ type: "ai_typing", tripId: tripIdRef.current }));
    }
  }, []);

  const sendAiStopTyping = useCallback(() => {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ type: "ai_stop_typing", tripId: tripIdRef.current }));
    }
  }, []);

  const sendMessage = useCallback(
    async (text: string, replyTo?: string, clientMessageKey?: string) => {
      const tid = tripIdRef.current;
      if (!tid) return null;
      try {
        const msg = await api.post<any>(`/trips/${tid}/messages`, { text, replyTo, clientMessageKey });
        useTripsStore.getState().addGroupMessage(tid, {
          id: msg.id,
          userId: msg.user_id,
          text: msg.text,
          timestamp: msg.created_at,
          type: "user",
          replyTo: msg.reply_to,
          reactions: [],
        });
        sendStopTyping();
        return msg;
      } catch (err) {
        console.error("[chat] sendMessage error:", err);
        throw err;
      }
    },
    [sendStopTyping]
  );

  const addReaction = useCallback(async (messageId: string, emoji: string) => {
    const tid = tripIdRef.current;
    if (!tid) return;
    try {
      await api.patch<any>(`/trips/${tid}/messages/${messageId}/reactions`, { emoji });
    } catch (err) {
      console.error("[chat] addReaction error:", err);
      throw err;
    }
  }, []);

  const createPoll = useCallback(async (question: string, options: string[], clientMessageKey?: string) => {
    const tid = tripIdRef.current;
    if (!tid) return null;
    try {
      const msg = await api.post<any>(`/trips/${tid}/polls`, { question, options, clientMessageKey });
      useTripsStore.getState().addGroupMessage(tid, {
        id: msg.id,
        userId: msg.user_id,
        text: msg.text,
        timestamp: msg.created_at,
        type: "poll",
        reactions: [],
        poll: msg.poll,
        userName: msg.userName,
        userAvatar: msg.userAvatar,
      });
      return msg;
    } catch (err) {
      console.error("[chat] createPoll error:", err);
      throw err;
    }
  }, []);

  const votePoll = useCallback(async (messageId: string, optionId: string) => {
    const tid = tripIdRef.current;
    if (!tid) return;
    try {
      const result = await api.post<{ poll: any }>(`/trips/${tid}/polls/${messageId}/vote`, { optionId });
      useTripsStore.getState().updateGroupMessage(tid, messageId, { poll: result.poll });
    } catch (err) {
      console.error("[chat] votePoll error:", err);
      throw err;
    }
  }, []);

  const sendLocationShare = useCallback((lat: number, lng: number) => {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ type: "location_share", lat, lng }));
    }
  }, []);

  const sendLocationOff = useCallback(() => {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ type: "location_off" }));
    }
  }, []);

  const deleteMessage = useCallback(async (messageId: string) => {
    const tid = tripIdRef.current;
    if (!tid) return;
    try {
      await api.delete(`/trips/${tid}/messages/${messageId}`);
      useTripsStore.getState().removeGroupMessage(tid, messageId);
    } catch (err) {
      console.error("[chat] deleteMessage error:", err);
      throw err;
    }
  }, []);

  const editMessage = useCallback(async (messageId: string, text: string) => {
    const tid = tripIdRef.current;
    if (!tid) return;
    try {
      const updated = await api.patch<{
        id: string;
        text: string;
        edited_at?: string;
      }>(`/trips/${tid}/messages/${messageId}`, { text });
      useTripsStore.getState().updateGroupMessage(tid, messageId, {
        text: updated.text,
        editedAt: updated.edited_at ?? new Date().toISOString(),
      });
    } catch (err) {
      console.error("[chat] editMessage error:", err);
      throw err;
    }
  }, []);

  const loadMoreMessages = useCallback(async () => {
    const tid = tripIdRef.current;
    if (!tid) return false;
    return useTripsStore.getState().loadMoreGroupMessages(tid);
  }, []);

  const markAsRead = useCallback(async (lastReadMessageId: string) => {
    const tid = tripIdRef.current;
    if (!tid) return;
    await useTripsStore.getState().markChatRead(tid, lastReadMessageId);
  }, []);

  const connected = connectionState === "connected";

  return {
    connected,
    connectionState,
    onlineUsers,
    typingUsers,
    sendMessage,
    sendTyping,
    sendStopTyping,
    sendAiTyping,
    sendAiStopTyping,
    addReaction,
    createPoll,
    votePoll,
    sendLocationShare,
    sendLocationOff,
    deleteMessage,
    editMessage,
    loadMoreMessages,
    markAsRead,
  };
}
