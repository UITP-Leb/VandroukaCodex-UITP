import { NextRequest, NextResponse } from "next/server";
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  attachAuthCookies,
  clearAuthCookies,
} from "@/lib/authCookies";
import { visitorHeaders } from "@/lib/backendVisitorHeaders";
import { readJsonObject } from "@/lib/requestBody";

const BACKEND = (process.env.BACKEND_URL ?? "http://localhost:4000").replace(/\/$/, "");

type BackendReply = { response: Response; body: Record<string, unknown> };

/**
 * A refresh token works once, but one browser can send it twice: from two tabs,
 * or again when the answer was lost on the way. Such a request gets the pair that
 * the first one received. Next.js runs as one process.
 */
const REFRESH_REUSE_MS = 30_000;
const refreshes = new Map<string, { reply: Promise<BackendReply>; nextToken?: string }>();

async function backendJson(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, cache: "no-store" });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  return { response, body };
}

async function refreshOnce(refreshToken: string, visitor: Record<string, string>) {
  const existing = refreshes.get(refreshToken);
  if (existing) return existing.reply;

  const entry: { reply: Promise<BackendReply>; nextToken?: string } = {
    reply: backendJson(`${BACKEND}/api/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...visitor },
      body: JSON.stringify({ refreshToken }),
    }),
  };
  refreshes.set(refreshToken, entry);
  const forget = () => {
    if (refreshes.get(refreshToken) === entry) refreshes.delete(refreshToken);
  };
  entry.reply.then(({ response, body }) => {
    if (!response.ok || typeof body.refreshToken !== "string") return forget();
    entry.nextToken = body.refreshToken;
    setTimeout(forget, REFRESH_REUSE_MS).unref?.();
  }, forget);
  return entry.reply;
}

/** The tokens a sign-out must revoke: the browser may not have received the last one yet. */
async function endRefreshChain(refreshToken: string): Promise<string[]> {
  const tokens = [refreshToken];
  for (let entry = refreshes.get(refreshToken); entry; entry = refreshes.get(tokens.at(-1)!)) {
    await entry.reply.catch(() => undefined);
    if (!entry.nextToken) break;
    tokens.push(entry.nextToken);
  }
  for (const [used, entry] of refreshes) {
    if (tokens.includes(used) || (entry.nextToken && tokens.includes(entry.nextToken))) refreshes.delete(used);
  }
  return tokens;
}

/** Without a text the page shows its own one, in the language of the visitor. */
function unavailable() {
  return NextResponse.json({ code: "SESSION_UNAVAILABLE" }, { status: 503 });
}

function publicAuthBody(body: Record<string, unknown>) {
  const { refreshToken: _refreshToken, ...safe } = body;
  return safe;
}

function responseWithCookies(body: Record<string, unknown>, status: number) {
  const accessToken = body.accessToken;
  const refreshToken = body.refreshToken;
  const response = NextResponse.json(publicAuthBody(body), { status });
  if (status >= 200 && status < 300 && typeof accessToken === "string" && typeof refreshToken === "string") {
    return attachAuthCookies(response, { accessToken, refreshToken });
  }
  return response;
}

async function fetchUser(accessToken: string, visitor: Record<string, string>) {
  return backendJson(`${BACKEND}/api/auth/me`, {
    headers: { Authorization: `Bearer ${accessToken}`, ...visitor },
  });
}

/** Login/register BFF: refresh token is written directly into HttpOnly cookie and never returned to browser JS. */
export async function POST(req: NextRequest) {
  const body = await readJsonObject(req);
  const action = body.action === "register" ? "register" : body.action === "login" ? "login" : null;
  if (!action) return NextResponse.json({ error: "Unsupported session action" }, { status: 400 });

  const payload = { ...body };
  delete payload.action;

  try {
    const result = await backendJson(`${BACKEND}/api/auth/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...visitorHeaders(req) },
      body: JSON.stringify(payload),
    });
    return responseWithCookies(result.body, result.response.status);
  } catch {
    return unavailable();
  }
}

/** Restore session from HttpOnly cookies without exposing the refresh token. */
export async function GET(req: NextRequest) {
  const currentAccess = req.cookies.get(ACCESS_COOKIE)?.value;
  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
  const visitor = visitorHeaders(req);

  if (currentAccess) {
    try {
      const me = await fetchUser(currentAccess, visitor);
      if (me.response.ok && me.body) {
        return NextResponse.json({ user: me.body, accessToken: currentAccess });
      }
      if (me.response.status >= 500) return unavailable();
      if (![401, 403].includes(me.response.status)) {
        return NextResponse.json({ error: me.body.error, code: "SESSION_CHECK_FAILED" }, { status: me.response.status });
      }
    } catch {
      return unavailable();
    }
  }

  if (!refreshToken) {
    const response = NextResponse.json({ user: null, accessToken: null });
    return currentAccess ? clearAuthCookies(response) : response;
  }

  try {
    const refreshed = await refreshOnce(refreshToken, visitor);
    if (!refreshed.response.ok) {
      if (refreshed.response.status >= 500) return unavailable();
      const response = NextResponse.json({
        user: null,
        accessToken: null,
        error: refreshed.body.error,
        code: "SESSION_EXPIRED",
      }, { status: refreshed.response.status });
      return [401, 403].includes(refreshed.response.status) ? clearAuthCookies(response) : response;
    }

    const accessToken = refreshed.body.accessToken;
    const nextRefreshToken = refreshed.body.refreshToken;
    if (typeof accessToken !== "string" || typeof nextRefreshToken !== "string") {
      return unavailable();
    }

    const me = await fetchUser(accessToken, visitor);
    if (!me.response.ok || !me.body) {
      if (me.response.status >= 500) return unavailable();
      const response = NextResponse.json({
        user: null,
        accessToken: null,
        error: me.body.error,
        code: "SESSION_EXPIRED",
      }, { status: me.response.status || 401 });
      return [401, 403, 404].includes(me.response.status) ? clearAuthCookies(response) : response;
    }

    const response = NextResponse.json({ user: me.body, accessToken });
    return attachAuthCookies(response, { accessToken, refreshToken: nextRefreshToken });
  } catch {
    return unavailable();
  }
}

export async function DELETE(req: NextRequest) {
  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
  if (refreshToken) {
    await Promise.all((await endRefreshChain(refreshToken)).map((token) => fetch(`${BACKEND}/api/auth/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: token }),
    }).catch(() => undefined)));
  }
  const response = NextResponse.json({ ok: true });
  return clearAuthCookies(response);
}
