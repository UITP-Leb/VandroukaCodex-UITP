import jwt, { type SignOptions } from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { requireEnv } from "../env.js";

const SECRET: string = requireEnv("JWT_SECRET");
const ACCESS_TTL = (process.env.JWT_ACCESS_TTL ?? "15m") as SignOptions["expiresIn"];
const REFRESH_TTL = (process.env.JWT_REFRESH_TTL ?? "30d") as SignOptions["expiresIn"];

export interface AccessPayload {
  sub: string;
  email: string;
  name: string;
}

type TokenKind = "access" | "refresh";

export function signAccess(payload: AccessPayload): string {
  return jwt.sign({ ...payload, typ: "access" satisfies TokenKind }, SECRET, { expiresIn: ACCESS_TTL });
}

export function signRefresh(payload: { sub: string }): string {
  return jwt.sign({ ...payload, typ: "refresh" satisfies TokenKind }, SECRET, { expiresIn: REFRESH_TTL, jwtid: randomUUID() });
}

/** One key signs both kinds, so a token is accepted only where its own kind is expected. */
function verifyKind<T extends object>(token: string, expected: TokenKind): T | null {
  try {
    const payload = jwt.verify(token, SECRET) as T & { typ?: unknown; email?: unknown };
    // Tokens issued before the kind was recorded stay valid: only access tokens name the e-mail.
    const kind = payload.typ ?? (typeof payload.email === "string" ? "access" : "refresh");
    return kind === expected ? payload : null;
  } catch {
    return null;
  }
}

export function verifyAccess(token: string): AccessPayload | null {
  return verifyKind<AccessPayload>(token, "access");
}

export function verifyRefresh(token: string): { sub: string } | null {
  return verifyKind<{ sub: string }>(token, "refresh");
}

export function refreshExpiryDate(): string {
  const days = 30;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}
