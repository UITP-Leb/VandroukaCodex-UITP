import type { WebSocket } from "ws";
import { AI_GUIDE_USER_ID } from "../constants/aiGuide.js";

export interface WsClient {
  ws: WebSocket;
  userId: string;
  userName: string;
  tripId: string;
  /** Group chat is a paid feature: without it a member gets the trip's updates but no messages. */
  canReadChat: boolean;
  /** Asked Alesya and has not reported the end of her answer yet. */
  awaitsAlesya?: boolean;
}

interface LiveLocation {
  userId: string;
  userName: string;
  lat: number;
  lng: number;
  at: number;
}

interface Room {
  clients: Set<WsClient>;
  /** The last point of each person and the connection that sent it: the point ends with that connection. */
  locations: Map<string, { source: WsClient; point: LiveLocation }>;
}

/** Events with the content of the group chat. */
const CHAT_EVENTS = new Set(["new_message", "message_updated", "message_deleted", "message_restored", "reaction_updated", "poll_voted"]);

class Hub {
  private rooms = new Map<string, Room>();

  join(client: WsClient) {
    let room = this.rooms.get(client.tripId);
    if (!room) {
      room = { clients: new Set(), locations: new Map() };
      this.rooms.set(client.tripId, room);
    }
    room.clients.add(client);
    // Snapshot of who is online
    const users = Array.from(
      new Map(Array.from(room.clients).map((c) => [c.userId, { userId: c.userId, userName: c.userName }])).values()
    );
    this.send(client.ws, { type: "online_users", users });
    // Sent even when empty: a client that reconnects has to forget the points of people who left meanwhile.
    this.send(client.ws, {
      type: "locations_snapshot",
      locations: Array.from(room.locations.values(), ({ point }) => point),
    });
    this.broadcast(
      client.tripId,
      { type: "user_online", userId: client.userId, userName: client.userName },
      { exceptUser: client.userId }
    );
  }

  leave(client: WsClient) {
    const room = this.rooms.get(client.tripId);
    if (!room?.clients.delete(client)) return;
    if (room.locations.get(client.userId)?.source === client) this.clearLocation(client);
    if (client.awaitsAlesya) this.broadcast(client.tripId, { type: "ai_stop_typing", userId: AI_GUIDE_USER_ID });
    const stillHere = Array.from(room.clients).some((c) => c.userId === client.userId);
    // The tab that closed may have been the one with the unfinished message.
    this.broadcast(client.tripId, { type: stillHere ? "stop_typing" : "user_offline", userId: client.userId });
    if (room.clients.size === 0) this.rooms.delete(client.tripId);
  }

  setLocation(client: WsClient, lat: number, lng: number) {
    const room = this.rooms.get(client.tripId);
    if (!room?.clients.has(client)) return;
    const point = { userId: client.userId, userName: client.userName, lat, lng, at: Date.now() };
    room.locations.set(client.userId, { source: client, point });
    this.broadcast(client.tripId, { type: "location_update", ...point });
  }

  clearLocation(client: WsClient) {
    const room = this.rooms.get(client.tripId);
    if (!room) return;
    room.locations.delete(client.userId);
    this.broadcast(client.tripId, { type: "location_off", userId: client.userId });
  }

  broadcast(tripId: string, payload: unknown, opts: { exceptUser?: string } = {}) {
    const room = this.rooms.get(tripId);
    if (!room) return;
    const data = JSON.stringify(payload);
    const chatOnly = CHAT_EVENTS.has((payload as { type?: string }).type ?? "");
    for (const client of room.clients) {
      if (opts.exceptUser && client.userId === opts.exceptUser) continue;
      if (chatOnly && !client.canReadChat) continue;
      try {
        client.ws.send(data);
      } catch {
        /* socket may be closing */
      }
    }
  }

  sendToUsers(tripId: string, userIds: Iterable<string>, payload: unknown) {
    const room = this.rooms.get(tripId);
    if (!room) return;
    const recipients = new Set(userIds);
    const data = JSON.stringify(payload);
    for (const client of room.clients) {
      if (!recipients.has(client.userId)) continue;
      try {
        client.ws.send(data);
      } catch {
        /* socket may be closing */
      }
    }
  }

  disconnectUser(tripId: string, userId: string, reason = "Trip access revoked") {
    const room = this.rooms.get(tripId);
    if (!room) return;
    for (const client of Array.from(room.clients)) {
      if (client.userId !== userId) continue;
      this.send(client.ws, { type: "access_revoked", tripId, reason });
      try {
        client.ws.close(4003, reason.slice(0, 120));
      } catch {
        this.leave(client);
      }
    }
  }

  /** The trip no longer exists: tell everybody who has it open and close their connections. */
  closeTrip(tripId: string, userId: string) {
    const room = this.rooms.get(tripId);
    if (!room) return;
    for (const client of Array.from(room.clients)) {
      this.send(client.ws, { type: "trip_deleted", tripId, userId });
      try {
        client.ws.close(4003, "Trip deleted");
      } catch {
        this.leave(client);
      }
    }
  }

  private send(ws: WebSocket, payload: unknown) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      /* ignore */
    }
  }
}

export const hub = new Hub();
