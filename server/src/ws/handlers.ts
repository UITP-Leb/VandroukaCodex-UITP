import type { WebSocket, RawData } from "ws";
import type { WsClient } from "./hub.js";
import { hub } from "./hub.js";
import { AI_GUIDE_USER_ID, AI_GUIDE_USER_NAME } from "../constants/aiGuide.js";
import { isTripMember } from "../trips/access.js";
import { getEffectiveBillingAccess } from "../billing/service.js";

function positiveInterval(name: string, fallback: number): number {
  const parsed = Number(process.env[name] ?? fallback);
  return Number.isFinite(parsed) && parsed >= 5_000 ? Math.round(parsed) : fallback;
}

const MEMBERSHIP_RECHECK_MS = positiveInterval("WS_MEMBERSHIP_RECHECK_MS", 30_000);

/** These only withdraw something or keep the connection alive, so they work without the database too. */
const HANDLED_WITHOUT_CHECK = new Set<unknown>(["ping", "stop_typing", "ai_stop_typing", "location_off"]);

/** The rule of `GET /trips/:tripId/messages`. */
export async function hasPaidChat(tripId: string, userId: string): Promise<boolean> {
  return (await getEffectiveBillingAccess(userId, tripId)).tier !== "FREE";
}

export function attachHandlers(ws: WebSocket, client: WsClient) {
  hub.join(client);

  const recheckAccess = async () => {
    if (!(await isTripMember(client.tripId, client.userId))) {
      hub.disconnectUser(client.tripId, client.userId, "Trip access revoked");
      return;
    }
    client.canReadChat = await hasPaidChat(client.tripId, client.userId);
  };
  const accessTimer = setInterval(() => void recheckAccess().catch(() => undefined), MEMBERSHIP_RECHECK_MS);
  accessTimer.unref();

  const handleMessage = async (raw: RawData) => {
    let msg: unknown;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    const body = msg as Record<string, unknown>;

    // A failed query says nothing about the membership: only a clear refusal ends the connection.
    const allowed = await isTripMember(client.tripId, client.userId).catch(() => null);
    if (allowed === false) {
      hub.disconnectUser(client.tripId, client.userId, "Trip access revoked");
      return;
    }
    if (allowed === null && !HANDLED_WITHOUT_CHECK.has(body.type)) return;
    // The connection may have ended during the check.
    if (ws.readyState !== ws.OPEN) return;

    switch (body.type) {
      case "ping":
        try {
          ws.send(JSON.stringify({ type: "pong" }));
        } catch { /* noop */ }
        break;
      case "typing":
        hub.broadcast(
          client.tripId,
          { type: "typing", userId: client.userId, userName: client.userName },
          { exceptUser: client.userId }
        );
        break;
      case "stop_typing":
        hub.broadcast(
          client.tripId,
          { type: "stop_typing", userId: client.userId },
          { exceptUser: client.userId }
        );
        break;
      case "ai_typing":
        client.awaitsAlesya = true;
        hub.broadcast(
          client.tripId,
          {
            type: "ai_typing",
            userId: AI_GUIDE_USER_ID,
            userName: AI_GUIDE_USER_NAME,
          },
          { exceptUser: client.userId }
        );
        break;
      case "ai_stop_typing":
        client.awaitsAlesya = false;
        hub.broadcast(
          client.tripId,
          {
            type: "ai_stop_typing",
            userId: AI_GUIDE_USER_ID,
          },
          { exceptUser: client.userId }
        );
        break;
      case "location_share": {
        const lat = body.lat;
        const lng = body.lng;
        if (
          typeof lat === "number" && Number.isFinite(lat) && lat >= -90 && lat <= 90 &&
          typeof lng === "number" && Number.isFinite(lng) && lng >= -180 && lng <= 180
        ) {
          hub.setLocation(client, lat, lng);
        }
        break;
      }
      case "location_off":
        hub.clearLocation(client);
        break;
    }
  };

  // One after another: "stop sharing" must not overtake the point that was sent before it.
  let queue = Promise.resolve();
  ws.on("message", (raw: RawData) => {
    queue = queue.then(() => handleMessage(raw)).catch((err) => {
      console.warn("[ws] message handling failed:", err instanceof Error ? err.message : err);
    });
  });

  const cleanup = () => {
    clearInterval(accessTimer);
    hub.leave(client);
  };
  ws.on("close", cleanup);
  ws.on("error", cleanup);
}
