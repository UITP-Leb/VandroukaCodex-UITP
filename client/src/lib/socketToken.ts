/** The access token for a WebSocket address. Unlike `apiFetch`, a socket never learns that its token was refused. */
import { getAccessToken, tryRefreshTokens } from "./apiClient";

const EXPIRY_MARGIN_MS = 10_000;

function isExpired(token: string): boolean {
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: number };
    return typeof payload.exp === "number" && payload.exp * 1000 - Date.now() < EXPIRY_MARGIN_MS;
  } catch {
    return false;
  }
}

/** `refused`: the last connection ended before it opened, so the present token is not to be trusted. */
export async function getSocketToken(refused: boolean): Promise<string | null> {
  const token = getAccessToken();
  if (refused || !token || isExpired(token)) await tryRefreshTokens();
  return getAccessToken();
}
