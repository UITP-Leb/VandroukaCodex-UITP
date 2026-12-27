import { createHash } from "node:crypto";
import type { Request, RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import { clientIpBucket, resolveClientIp } from "../lib/clientIp.js";
import type { AuthedRequest } from "./middleware.js";

const WINDOW_MS = 15 * 60 * 1000;
/** Browser suites sign in far more often than a person does; honoured in QA only. */
const qaAttempts = process.env.APP_ENV === "qa" ? Number(process.env.QA_AUTH_ATTEMPTS) : NaN;
export const AUTH_ATTEMPTS_PER_ACCOUNT = qaAttempts > 0 ? qaAttempts : 20;
export const AUTH_ATTEMPTS_PER_IP = qaAttempts > 0 ? qaAttempts : 100;
export const RESET_LETTERS_PER_HOUR = qaAttempts > 0 ? qaAttempts : 5;
export const PUBLIC_FORMS_PER_HOUR = qaAttempts > 0 ? qaAttempts : 10;

const sharedOptions = {
  windowMs: WINDOW_MS,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts, try again later", code: "VERIFICATION_CODE_RATE_LIMITED" },
};

function hashedEmail(req: Request): string | null {
  const email: unknown = req.body?.email;
  if (typeof email !== "string") return null;
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/** Mirrors the handlers: a signed-in user is the target even if the body names another email. */
function accountKey(req: AuthedRequest): string {
  if (req.user?.sub) return `user:${req.user.sub}`;
  const email = hashedEmail(req);
  return email ? `email:${email}` : "none";
}

/** Caps one address that walks through many accounts. */
const perIp = rateLimit({
  ...sharedOptions,
  max: AUTH_ATTEMPTS_PER_IP,
  keyGenerator: (req) => clientIpBucket(resolveClientIp(req)),
});

/** Caps attempts on one account from one address without affecting other visitors. */
const perIpAndAccount = rateLimit({
  ...sharedOptions,
  max: AUTH_ATTEMPTS_PER_ACCOUNT,
  keyGenerator: (req) => `${clientIpBucket(resolveClientIp(req))}|${accountKey(req as AuthedRequest)}`,
});

/** Place after optionalAuth on routes that act on the signed-in user. */
export const authAttemptLimit: RequestHandler = (req, res, next) => {
  void perIp(req, res, (error?: unknown) => {
    if (error) return next(error);
    void perIpAndAccount(req, res, next);
  });
};

/** Letters that one mailbox receives, whoever asks. An unknown address is counted the same way. */
export const resetLetterLimit = rateLimit({
  ...sharedOptions,
  windowMs: 60 * 60 * 1000,
  max: RESET_LETTERS_PER_HOUR,
  keyGenerator: (req) => hashedEmail(req) ?? "none",
});

/** For a form that is open to everyone. Place it before the body is read; every form counts by itself. */
export const publicFormLimit = () => rateLimit({
  ...sharedOptions,
  windowMs: 60 * 60 * 1000,
  max: PUBLIC_FORMS_PER_HOUR,
  message: { error: "Too many attempts, try again later", code: "TOO_MANY_REQUESTS" },
  keyGenerator: (req) => clientIpBucket(resolveClientIp(req)),
});
