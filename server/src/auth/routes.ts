import { Router, type NextFunction, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { execute, query, queryOne, runInTransaction } from "../db.js";
import type { UserRow } from "../db/types.js";
import { clientErrorStatus } from "../lib/httpErrors.js";
import { uuid } from "../lib/ids.js";
import { buildRegistrationDefaults } from "../profile/defaults.js";
import { isProfileSetupComplete } from "../profile/completion.js";
import type { ProfileRow } from "../profile/types.js";
import { MAX_DISPLAY_NAME_LENGTH, shortDisplayName } from "./displayName.js";
import { signAccess, signRefresh, verifyRefresh, refreshExpiryDate } from "./jwt.js";
import { optionalAuth, requireAuth, type AuthedRequest } from "./middleware.js";
import { authAttemptLimit, resetLetterLimit } from "./rateLimit.js";
import { storedTokenHash } from "./tokenHash.js";
import {
  EMAIL_VERIFICATION_CODE_TTL_MS,
  EmailTakenError,
  cancelEmailChange,
  completeEmailVerification,
  findPendingRegistration,
  findRegistration,
  hashVerificationCode,
  reserveCodeAttempt,
  safeCompareHex,
  storeVerificationCode,
  temporaryVerificationCode,
  type VerificationChallenge,
} from "./emailVerification.js";
import { publicFrontendUrl } from "../lib/publicUrl.js";
import { FORMER_MEMBER_SOURCE } from "../trips/budgetAllocations.js";
import { releaseMemberPlacesInTx } from "../trips/selectionChanges.js";
import { revokeShareLinksOfMemberInTx } from "../trips/shareService.js";
import { hub } from "../ws/hub.js";
import { isEmailDeliveryConfigured, sendMail } from "../lib/email.js";
import { removeUnusedAvatarFile } from "../routes/uploads.js";
import { emailVerificationCopy, passwordResetEmailCopy, normalizePublicMessageLocale, statedMessageLocale, userMessageLocale, escapeMessageHtml, type PublicMessageLocale } from "../lib/publicMessageCopy.js";

export const authRouter = Router();

/** The seed is sent to the picture service, so it must not identify the person. */
function defaultAvatar(userId: string): string {
  return `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(userId)}`;
}

function publicUser(u: UserRow & Partial<Pick<ProfileRow, "profile_complete" | "onboarding_step" | "profile_json">>) {
  const profileRow = {
    id: u.id,
    email: u.email,
    name: u.name,
    avatar: u.avatar,
    is_verified: u.is_verified,
    profile_complete: u.profile_complete ?? false,
    onboarding_step: u.onboarding_step ?? 0,
    profile_json: u.profile_json ?? {},
    notifications_json: {},
    privacy_json: {},
    billing_json: {},
    security_json: {},
    support_tickets_json: [],
    deleted_at: null,
  } satisfies ProfileRow;

  return {
    id: u.id,
    email: u.email,
    name: u.name,
    avatar: u.avatar ?? undefined,
    isVerified: !!u.is_verified,
    isGuest: false,
    profileComplete: isProfileSetupComplete(profileRow),
    onboardingStep: u.onboarding_step ?? 0,
  };
}

async function issueTokens(u: UserRow) {
  const accessToken = signAccess({ sub: u.id, email: u.email, name: shortDisplayName(u.name) });
  const refreshToken = signRefresh({ sub: u.id });
  await query(
    `INSERT INTO refresh_tokens (token, user_id, expires_at) VALUES ($1, $2, $3)
     ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at`,
    [storedTokenHash(refreshToken), u.id, refreshExpiryDate()]
  );
  return { accessToken, refreshToken };
}

export function shouldVerifyEmail(): boolean {
  return process.env.EMAIL_VERIFICATION_REQUIRED !== "false";
}

async function deliverRegistrationVerification(
  email: string,
  verification: VerificationChallenge,
  locale: PublicMessageLocale = "ru"
): Promise<boolean> {
  if (temporaryVerificationCode()) return false;
  await sendVerificationEmail(email, verification.code, "verify", verification.token, locale);
  return true;
}

class EmailDeliveryUnavailableError extends Error {
  constructor() {
    super("Сервис отправки писем временно недоступен. Повторите попытку через минуту.");
    this.name = "EmailDeliveryUnavailableError";
  }
}

export function emailDeliveryError(res: Response) {
  return res.status(503).json({
    error: "Сервис отправки писем временно недоступен. Повторите попытку через минуту.",
    code: "EMAIL_SEND_FAILED",
  });
}

const registerSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8),
  name: z.string().min(1).max(MAX_DISPLAY_NAME_LENGTH).optional(),
});

function sendAuthValidationError(
  res: Response,
  error: z.ZodError,
  mode: "register" | "login"
) {
  const issue = error.issues[0];
  const field = issue?.path[0];
  if (field === "email") {
    return res.status(400).json({ error: "Введите корректный email", code: "INVALID_EMAIL" });
  }
  if (field === "password") {
    if (mode === "register") {
      return res.status(400).json({
        error: "Пароль должен содержать минимум 8 символов",
        code: "PASSWORD_TOO_SHORT",
        minLength: 8,
      });
    }
    return res.status(400).json({ error: "Введите пароль", code: "PASSWORD_REQUIRED" });
  }
  if (field === "name") {
    if (issue?.code === "too_big") return res.status(400).json({ error: "Имя слишком длинное", code: "NAME_TOO_LONG" });
    return res.status(400).json({ error: "Введите имя", code: "NAME_REQUIRED" });
  }
  return res.status(400).json({ error: "Проверьте введённые данные", code: "AUTH_PAYLOAD_INVALID" });
}

authRouter.post("/register", authAttemptLimit, async (req, res) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) return sendAuthValidationError(res, parsed.error, "register");
    const { email, password, name } = parsed.data;
    const normalizedEmail = email.trim().toLowerCase();
    const displayName = name?.trim() || normalizedEmail.split("@")[0] || "Traveler";
    const findAccount = () => queryOne<{ id: string; is_verified: boolean }>(
      "SELECT id, is_verified FROM users WHERE lower(email) = $1",
      [normalizedEmail]
    );
    const alreadyRegistered = () => res.status(409).json({
      error: "Этот email уже зарегистрирован",
      code: "EMAIL_ALREADY_REGISTERED",
    });
    const existing = await findAccount();
    if (existing?.is_verified) return alreadyRegistered();
    if (shouldVerifyEmail() && !isEmailDeliveryConfigured() && !temporaryVerificationCode()) {
      return emailDeliveryError(res);
    }
    if (existing && !shouldVerifyEmail()) {
      return res.status(409).json({
        error: "Аккаунт уже создан. Войдите с паролем, указанным при регистрации.",
        code: "ACCOUNT_EXISTS_UNVERIFIED",
      });
    }
    const pending = { passwordHash: await bcrypt.hash(password, 10), name: displayName };
    const sendAnotherCode = async (accountId: string) => {
      // Anyone can type someone else's address here, so the account keeps its
      // password and name until this mailbox is confirmed.
      const verification = await storeVerificationCode(accountId, normalizedEmail, { allowTemporaryCode: true, pending });
      const delivered = await deliverRegistrationVerification(normalizedEmail, verification, normalizePublicMessageLocale(req.get("accept-language")));
      return res.status(202).json({
        ok: true,
        verificationRequired: true,
        temporaryVerification: !delivered,
        email: normalizedEmail,
        registrationId: verification.id,
        message: delivered
          ? "Мы отправили новый код подтверждения на вашу почту."
          : "Используйте временный код подтверждения.",
      });
    };
    if (existing) return await sendAnotherCode(existing.id);

    const id = uuid();
    const avatar = defaultAvatar(id);
    const defaults = buildRegistrationDefaults(displayName, normalizedEmail, avatar, statedMessageLocale(req.get("accept-language")));
    const inserted = await execute(
      `INSERT INTO users (
         id, email, password_hash, name, avatar, is_verified,
         profile_json, notifications_json, privacy_json, billing_json, security_json,
         profile_complete, onboarding_step,
         created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,false,0,now(),now())
       ON CONFLICT DO NOTHING`,
      [
        id,
        normalizedEmail,
        pending.passwordHash,
        displayName,
        avatar,
        !shouldVerifyEmail(),
        JSON.stringify(defaults.profile_json),
        JSON.stringify(defaults.notifications_json),
        JSON.stringify(defaults.privacy_json),
        JSON.stringify(defaults.billing_json),
        JSON.stringify(defaults.security_json),
      ]
    );
    if (inserted === 0) {
      // The form was sent twice at once: go on with the account of the other request.
      const account = await findAccount();
      if (account) return account.is_verified ? alreadyRegistered() : await sendAnotherCode(account.id);
    }
    const user = await queryOne<UserRow>("SELECT * FROM users WHERE id = $1", [id]);
    if (!user) return res.status(500).json({ error: "Failed to create user" });

    if (shouldVerifyEmail()) {
      const verification = await storeVerificationCode(id, normalizedEmail, { allowTemporaryCode: true, pending });
      const delivered = await deliverRegistrationVerification(normalizedEmail, verification, normalizePublicMessageLocale(req.get("accept-language")));
      return res.status(201).json({
        ok: true,
        verificationRequired: true,
        temporaryVerification: !delivered,
        email: normalizedEmail,
        registrationId: verification.id,
        message: delivered
          ? "Код подтверждения отправлен на вашу почту."
          : "Используйте временный код подтверждения.",
      });
    }

    console.log("[auth] password account activated without email verification");
    const tokens = await issueTokens(user);
    res.json({ user: publicUser(user), ...tokens });
  } catch (err) {
    if (clientErrorStatus(err)) throw err;
    console.error("[auth] register error:", err);
    if (err instanceof EmailDeliveryUnavailableError) return emailDeliveryError(res);
    res.status(500).json({ error: "Не удалось создать аккаунт. Проверьте подключение к базе данных." });
  }
});

/** Compared when there is no such account, so both refusals take the same time. */
const ABSENT_ACCOUNT_HASH = bcrypt.hashSync(uuid(), 10);

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

authRouter.post("/login", authAttemptLimit, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return sendAuthValidationError(res, parsed.error, "login");
  const { email, password } = parsed.data;
  const normalizedEmail = email.trim().toLowerCase();
  const user = await queryOne<UserRow>("SELECT * FROM users WHERE lower(email) = $1", [normalizedEmail]);
  let passwordMatches = await bcrypt.compare(password, user?.password_hash || ABSENT_ACCOUNT_HASH);
  let pending = user && passwordMatches ? { passwordHash: user.password_hash, name: user.name } : null;
  if (user && !passwordMatches && !user.is_verified && shouldVerifyEmail()) {
    // Registered again before confirming the mailbox: the newer password is still pending.
    pending = await findPendingRegistration(user.id, password);
    passwordMatches = pending !== null;
  }
  if (!user || !passwordMatches) {
    return res.status(401).json({ error: "Неверный email или пароль", code: "INVALID_CREDENTIALS" });
  }
  if (!user.is_verified && !shouldVerifyEmail()) {
    await query(
      `UPDATE users
       SET is_verified = true,
           email_verification_token = NULL,
           email_verification_code_hash = NULL,
           email_verification_expires = NULL,
           email_verification_sent_at = NULL,
           updated_at = now()
       WHERE id = $1`,
      [user.id]
    );
    user.is_verified = true;
  }
  if (!user.is_verified && shouldVerifyEmail()) {
    if (!isEmailDeliveryConfigured() && !temporaryVerificationCode()) return emailDeliveryError(res);
    const verification = await storeVerificationCode(user.id, user.email, { allowTemporaryCode: true, pending: pending ?? undefined });
    try {
      const delivered = await deliverRegistrationVerification(user.email, verification, userMessageLocale((user as UserRow & { profile_json?: unknown }).profile_json, req.get("accept-language")));
      return res.status(403).json({
        error: delivered
          ? "Подтвердите email кодом из письма."
          : "Введите временный код подтверждения.",
        verificationRequired: true,
        temporaryVerification: !delivered,
        email: user.email,
        registrationId: verification.id,
      });
    } catch (err) {
      console.error("[auth] login verification email failed:", err);
      return emailDeliveryError(res);
    }
  }
  const tokens = await issueTokens(user);
  res.json({ user: publicUser(user), ...tokens });
});

/** Returned by register/login: tells which registration this browser made. */
const registrationIdSchema = z.string().uuid().optional().catch(undefined);

const emailCodeSchema = z.object({
  email: z.string().email(),
  registrationId: registrationIdSchema,
});

authRouter.post("/email-code", authAttemptLimit, async (req, res) => {
  const parsed = emailCodeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Valid email required" });

  const normalizedEmail = parsed.data.email.trim().toLowerCase();
  const temporaryCode = temporaryVerificationCode();
  if (!isEmailDeliveryConfigured() && !temporaryCode) return emailDeliveryError(res);
  const user = await queryOne<UserRow>("SELECT * FROM users WHERE lower(email) = $1", [normalizedEmail]);
  const temporaryVerification = Boolean(temporaryCode && user && !user.is_verified);
  if (user) {
    const pending = await findRegistration(user.id, parsed.data.registrationId);
    const verification = await storeVerificationCode(user.id, user.email, { allowTemporaryCode: temporaryVerification, pending });
    try {
      if (!temporaryVerification) {
        await sendVerificationEmail(
          user.email,
          verification.code,
          user.is_verified ? "login" : "verify",
          verification.token,
          userMessageLocale((user as UserRow & { profile_json?: unknown }).profile_json, req.get("accept-language"))
        );
      }
    } catch (err) {
      console.error("[auth] email-code delivery failed:", err);
      return emailDeliveryError(res);
    }
  }

  res.json({
    ok: true,
    email: normalizedEmail,
    message: "Если аккаунт существует, введите полученный код подтверждения.",
  });
});

/**
 * A row written by the previous release while it was being replaced holds the
 * token itself. Such a row is accepted once and expires within 30 days.
 */
function storedForms(refreshToken: string): string[] {
  return [storedTokenHash(refreshToken), refreshToken];
}

authRouter.post("/refresh", async (req, res) => {
  const refreshToken = req.body?.refreshToken;
  if (!refreshToken || typeof refreshToken !== "string") {
    return res.status(400).json({ error: "refreshToken required" });
  }
  // Consume in one statement so replay and concurrent refresh attempts cannot both succeed.
  const stored = await queryOne<{ user_id: string; expires_at: string }>(
    "DELETE FROM refresh_tokens WHERE token = ANY($1::text[]) RETURNING user_id, expires_at",
    [storedForms(refreshToken)]
  );
  if (!stored) return res.status(401).json({ error: "Invalid refresh token" });
  if (new Date(stored.expires_at).getTime() < Date.now()) {
    return res.status(401).json({ error: "Refresh token expired" });
  }
  const payload = verifyRefresh(refreshToken);
  if (!payload) return res.status(401).json({ error: "Invalid refresh token" });
  const user = await queryOne<UserRow>("SELECT * FROM users WHERE id = $1", [stored.user_id]);
  if (!user) return res.status(401).json({ error: "User no longer exists" });
  const tokens = await issueTokens(user);
  res.json(tokens);
});

authRouter.post("/logout", async (req, res) => {
  const refreshToken = req.body?.refreshToken;
  if (typeof refreshToken === "string") {
    await query("DELETE FROM refresh_tokens WHERE token = ANY($1::text[])", [storedForms(refreshToken)]);
  }
  res.status(204).end();
});

authRouter.get("/me", requireAuth, async (req: AuthedRequest, res) => {
  const user = await queryOne<UserRow>("SELECT * FROM users WHERE id = $1", [req.user!.sub]);
  if (!user) return res.status(404).json({ error: "User not found" });
  res.json(publicUser(user));
});

const profileSchema = z.object({ name: z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH).optional() });

authRouter.patch("/profile", requireAuth, async (req: AuthedRequest, res) => {
  const parsed = profileSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });
  const { name } = parsed.data;
  if (name) {
    await query("UPDATE users SET name = $1 WHERE id = $2", [name, req.user!.sub]);
  }
  const user = await queryOne<UserRow>("SELECT * FROM users WHERE id = $1", [req.user!.sub]);
  if (!user) return res.status(404).json({ error: "User not found" });
  res.json(publicUser(user));
});

authRouter.post("/forgot-password", authAttemptLimit, resetLetterLimit, async (req, res) => {
  if (!isEmailDeliveryConfigured()) return emailDeliveryError(res);
  const email = z.string().email().safeParse(req.body?.email);
  if (!email.success) return res.status(400).json({ error: "Invalid email" });
  const normalizedEmail = email.data.trim().toLowerCase();
  const user = await queryOne<{ id: string; email: string; profile_json: unknown }>(
    "SELECT id, email, profile_json FROM users WHERE lower(email) = $1",
    [normalizedEmail]
  );
  if (user) {
    const token = uuid();
    const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await query("UPDATE users SET reset_token = $1, reset_expires = $2 WHERE id = $3", [
      storedTokenHash(token),
      expires,
      user.id,
    ]);
    const appUrl = publicFrontendUrl();
    const resetCopy = passwordResetEmailCopy(userMessageLocale((user as UserRow & { profile_json?: unknown }).profile_json, req.get("accept-language")), `${appUrl}/reset-password?token=${token}`);
    // The answer does not depend on the letter, so it does not wait for the mail server.
    void sendMail({ to: user.email, ...resetCopy }).catch((err) => console.warn("[auth] forgot-password email failed:", err));
    if (process.env.NODE_ENV !== "production") {
      console.log("[auth] reset token (dev):", token);
    }
  }
  res.json({ ok: true });
});

const resetPasswordSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(8),
});

authRouter.post("/reset-password", async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });
  const user = await queryOne<{ id: string }>(
    "SELECT id FROM users WHERE reset_token = $1 AND reset_expires > now()",
    [storedTokenHash(parsed.data.token)]
  );
  if (!user) return res.status(400).json({ error: "Ссылка недействительна или истекла" });
  const hash = bcrypt.hashSync(parsed.data.password, 10);
  // The link was read in the mailbox, so it also confirms the address, and older
  // registration letters and address changes can no longer replace this password.
  await query(
    "UPDATE users SET password_hash = $1, reset_token = NULL, reset_expires = NULL, is_verified = true WHERE id = $2",
    [hash, user.id]
  );
  await cancelEmailChange(user.id);
  await completeEmailVerification(user.id);
  await query("DELETE FROM refresh_tokens WHERE user_id = $1", [user.id]);
  res.json({ ok: true, message: "Пароль изменён" });
});

type EmailCodePurpose = "verify" | "login";

async function sendVerificationEmail(
  email: string,
  code: string,
  purpose: EmailCodePurpose = "verify",
  token?: string,
  locale: PublicMessageLocale = "ru"
) {
  const appUrl = publicFrontendUrl();
  const verifyUrl = token
    ? `${appUrl}/verify-email?token=${encodeURIComponent(token)}`
    : `${appUrl}/verify-email?email=${encodeURIComponent(email)}`;
  const ttlMinutes = Math.round(EMAIL_VERIFICATION_CODE_TTL_MS / 60000);
  const copy = emailVerificationCopy(locale, purpose === "login", ttlMinutes);
  const safeUrl = escapeMessageHtml(verifyUrl);
  const sent = await sendMail({
    to: email,
    subject: copy.subject,
    text: `${copy.title}\n\n${copy.intro}\n\n${copy.code}: ${code}\n\n${copy.page}: ${verifyUrl}\n${copy.footer}`,
    html: `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#23312b">
      <h2>BELTRIP</h2><h3>${escapeMessageHtml(copy.title)}</h3>
      <p>${escapeMessageHtml(copy.intro)}</p>
      <div style="font-size:30px;font-weight:bold;letter-spacing:6px">${escapeMessageHtml(code)}</div>
      <p>${escapeMessageHtml(copy.footer)}</p>
      <p><a href="${safeUrl}">${escapeMessageHtml(copy.action)}</a></p>
    </div>`,
  });
  if (!sent) throw new EmailDeliveryUnavailableError();
}

authRouter.post("/verification-code", optionalAuth, authAttemptLimit, async (req: AuthedRequest, res) => {
  const email = z.string().email().optional().safeParse(req.body?.email);
  if (!email.success) return res.status(400).json({ error: "Invalid email" });

  const user = req.user?.sub
    ? await queryOne<UserRow & { is_verified: boolean }>(
        "SELECT id, email, is_verified, profile_json FROM users WHERE id = $1",
        [req.user.sub]
      )
    : email.data
      ? await queryOne<UserRow & { is_verified: boolean }>(
          "SELECT id, email, is_verified, profile_json FROM users WHERE lower(email) = $1",
          [email.data.trim().toLowerCase()]
        )
      : null;
  // Same answer as for an existing account: this endpoint is open to everyone.
  if (!user) return res.json({ ok: true, temporaryVerification: false });
  if (user.is_verified) return res.json({ ok: true, message: "Email already verified" });

  const pending = await findRegistration(user.id, registrationIdSchema.parse(req.body?.registrationId));
  const verification = await storeVerificationCode(user.id, user.email, { allowTemporaryCode: true, pending });
  try {
    const delivered = await deliverRegistrationVerification(user.email, verification, userMessageLocale((user as UserRow & { profile_json?: unknown }).profile_json, req.get("accept-language")));
    return res.json({
      ok: true,
      temporaryVerification: !delivered,
      message: delivered ? undefined : "Используйте временный код подтверждения.",
    });
  } catch (err) {
    console.error("[auth] verification email delivery failed:", err);
    return emailDeliveryError(res);
  }
});

const verifyEmailCodeSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/),
  email: z.string().email().optional(),
  registrationId: registrationIdSchema,
});

authRouter.post("/verify-email", optionalAuth, authAttemptLimit, async (req: AuthedRequest, res) => {
  const parsed = verifyEmailCodeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid code" });

  const email = parsed.data.email?.trim().toLowerCase();
  const user = req.user?.sub
    ? await queryOne<
        UserRow & {
          email_verification_code_hash: string | null;
          email_verification_expires: string | null;
        }
      >(
        "SELECT * FROM users WHERE id = $1",
        [req.user.sub]
      )
    : email
      ? await queryOne<
          UserRow & {
            email_verification_code_hash: string | null;
            email_verification_expires: string | null;
          }
        >(
          "SELECT * FROM users WHERE lower(email) = $1",
          [email]
        )
      : null;

  if (!user?.email_verification_code_hash || !user.email_verification_expires) {
    return res.status(400).json({ error: "Invalid verification code" });
  }
  if (new Date(user.email_verification_expires).getTime() < Date.now()) {
    return res.status(400).json({ error: "Verification code expired. Request a new code." });
  }

  if (!(await reserveCodeAttempt(user.id))) {
    return res.status(429).json({
      error: "Too many wrong codes. Open the link from the email or try again in an hour",
      code: "VERIFICATION_ATTEMPTS_EXCEEDED",
    });
  }

  const candidateHash = hashVerificationCode(user.email, parsed.data.code);
  const challenge = await queryOne<{ id: string }>(
    `SELECT id
     FROM email_verification_challenges
     WHERE user_id = $1
       AND code_hash = $2
       AND consumed_at IS NULL
       AND expires_at > now()
     ORDER BY created_at DESC
     LIMIT 1`,
    [user.id, candidateHash]
  );
  const matchesLegacyCode = safeCompareHex(candidateHash, user.email_verification_code_hash);
  if (!challenge && !matchesLegacyCode) {
    return res.status(400).json({ error: "Invalid verification code" });
  }

  const { passwordCleared } = await completeEmailVerification(user.id, {
    registrationId: parsed.data.registrationId,
    challengeId: challenge?.id,
  });

  const fullUser = await queryOne<UserRow>("SELECT * FROM users WHERE id = $1", [user.id]);
  if (!fullUser) return res.status(404).json({ error: "User not found" });
  const tokens = await issueTokens(fullUser);
  res.json({ user: publicUser(fullUser), ...tokens, passwordCleared });
});

authRouter.get("/verify-email", optionalAuth, async (req: AuthedRequest, res) => {
  const token = String(req.query.token ?? "").trim();
  if (!token) return res.status(400).json({ error: "Token required" });

  const challenge = await queryOne<{ id: string; user_id: string; expires_at: string; consumed_at: string | null; pending_email: string | null }>(
    `SELECT id, user_id, expires_at, consumed_at, pending_email
     FROM email_verification_challenges
     WHERE token = $1`,
    [token]
  );
  if (challenge?.consumed_at) return res.status(400).json({ error: "Ссылка уже использована" });
  if (challenge && new Date(challenge.expires_at).getTime() < Date.now()) {
    return res.status(400).json({ error: "Ссылка истекла. Запросите новую." });
  }

  const user = challenge
    ? { id: challenge.user_id, email_verification_expires: challenge.expires_at }
    : await queryOne<{ id: string; email_verification_expires: string }>(
        "SELECT id, email_verification_expires FROM users WHERE email_verification_token = $1",
        [token]
      );
  if (!user) return res.status(400).json({ error: "Ссылка недействительна" });
  if (new Date(user.email_verification_expires).getTime() < Date.now()) {
    return res.status(400).json({ error: "Ссылка истекла. Запросите новую." });
  }

  // A mistyped new address belongs to a stranger: only the account itself may confirm it.
  if (challenge?.pending_email && req.user?.sub !== challenge.user_id) {
    return res.status(401).json({ error: "Войдите в аккаунт, чтобы подтвердить новый email", code: "SIGN_IN_REQUIRED" });
  }

  let passwordCleared: boolean;
  try {
    ({ passwordCleared } = await completeEmailVerification(user.id, { challengeId: challenge?.id }));
  } catch (err) {
    if (!(err instanceof EmailTakenError)) throw err;
    return res.status(409).json({ error: "Этот email уже зарегистрирован", code: "EMAIL_ALREADY_REGISTERED" });
  }

  const fullUser = await queryOne<UserRow>("SELECT * FROM users WHERE id = $1", [user.id]);
  if (!fullUser) return res.status(404).json({ error: "User not found" });

  const tokens = await issueTokens(fullUser);
  res.json({ user: publicUser(fullUser), ...tokens, passwordCleared });
});

/** Written by Next in client/src/lib/authCookies.ts and sent along with same-origin API calls. */
function refreshTokenFromCookie(req: Request): string | null {
  const value = /(?:^|;\s*)vandrouka\.refreshToken=([^;]+)/.exec(req.get("cookie") ?? "")?.[1];
  return value ? value.trim() : null;
}

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8),
});

authRouter.post("/change-password", requireAuth, async (req: AuthedRequest, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });
  const user = await queryOne<{ id: string; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE id = $1",
    [req.user!.sub]
  );
  if (!user) return res.status(404).json({ error: "User not found" });
  if (!user.password_hash) {
    return res.status(400).json({ error: "У аккаунта ещё нет пароля. Задайте его по ссылке из письма.", code: "PASSWORD_NOT_SET" });
  }
  if (!bcrypt.compareSync(parsed.data.currentPassword, user.password_hash)) {
    return res.status(400).json({ error: "Неверный текущий пароль" });
  }
  const hash = bcrypt.hashSync(parsed.data.newPassword, 10);
  const currentSession = refreshTokenFromCookie(req);
  await runInTransaction(async (client) => {
    await client.query("UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2", [hash, user.id]);
    // Every other device signs in again; the browser that changed the password stays.
    await client.query("DELETE FROM refresh_tokens WHERE user_id = $1 AND token <> ALL($2::text[])", [
      user.id,
      currentSession ? storedForms(currentSession) : [],
    ]);
  });
  res.json({ ok: true, message: "Пароль изменён" });
});

const deleteAccountSchema = z.object({
  password: z.string().min(1).optional(),
});

authRouter.delete("/me", requireAuth, async (req: AuthedRequest, res) => {
  const parsed = deleteAccountSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });
  const user = await queryOne<{ id: string; email: string; avatar: string | null; password_hash: string; oauth_provider: string | null }>(
    "SELECT id, email, avatar, password_hash, oauth_provider FROM users WHERE id = $1",
    [req.user!.sub]
  );
  if (!user) return res.status(404).json({ error: "User not found" });

  if (user.password_hash && parsed.data.password !== undefined) {
    if (!bcrypt.compareSync(parsed.data.password, user.password_hash)) {
      return res.status(400).json({ error: "Неверный пароль" });
    }
  }

  const leftTripIds: string[] = [];
  const changedTripIds: string[] = [];
  await runInTransaction(async (client) => {
    // Every trip is locked first, like in any other change of a trip.
    const memberships = await client.query<{ trip_id: string; membership_id: string }>(
      `SELECT member.trip_id::text AS trip_id, member.membership_id
       FROM trip_members AS member JOIN trips AS trip ON trip.id = member.trip_id
       WHERE member.user_id = $1
       ORDER BY trip.id
       FOR UPDATE OF trip`,
      [user.id],
    );
    const ownedTrips = await client.query<{ id: string }>(
      "SELECT id::text AS id FROM trips WHERE owner_id = $1 FOR UPDATE",
      [user.id],
    );

    for (const trip of ownedTrips.rows) {
      const otherMembers = await client.query<{ user_id: string }>(
        "SELECT user_id::text AS user_id FROM trip_members WHERE trip_id = $1 AND user_id != $2 ORDER BY joined_at ASC LIMIT 1",
        [trip.id, user.id],
      );
      const successor = otherMembers.rows[0]?.user_id;

      if (!successor) {
        // A personal trip has nobody to inherit it. Deleting the trip first lets
        // all trip-scoped rows disappear via their normal ON DELETE CASCADE rules.
        await client.query("DELETE FROM trips WHERE id = $1", [trip.id]);
        continue;
      }

      await client.query(
        "UPDATE trips SET owner_id = $1, updated_at = now() WHERE id = $2",
        [successor, trip.id],
      );
      // A trip has exactly one organizer: the old one leaves before the new one is named.
      await client.query("DELETE FROM trip_members WHERE trip_id = $1 AND user_id = $2", [trip.id, user.id]);
      await client.query(
        "UPDATE trip_members SET role = 'organizer' WHERE trip_id = $1 AND user_id = $2",
        [trip.id, successor],
      );
    }

    // Costs that concern nobody else go with the account; otherwise the new
    // payer would find them in their personal budget. Opening the budget adds
    // its categories up again.
    await client.query(
      `DELETE FROM budget_expenses
       WHERE paid_by = $1
         AND source_kind IN ('manual', 'transport')
         AND booking_id IS NULL AND id NOT LIKE 'booking-expense-%'
         AND split_with::text[] <@ ARRAY[$2::text]`,
      [user.id, user.id],
    );

    // Shared trips survive account deletion. Legacy schemas contain several
    // non-cascading user references, so move financial/activity ownership to
    // the surviving trip owner before deleting the user row. The new payer did
    // not spend this money, so their personal budget leaves the costs out.
    await client.query(
      `UPDATE budget_expenses AS expense
       SET paid_by = trip.owner_id,
           source = CASE WHEN expense.source_kind = 'manual' THEN $2 ELSE expense.source END
       FROM trips AS trip
       WHERE expense.trip_id = trip.id
         AND expense.paid_by = $1
         AND trip.owner_id <> $1`,
      [user.id, FORMER_MEMBER_SOURCE],
    );
    await client.query(
      `UPDATE trip_bookings AS booking
       SET paid_by = trip.owner_id
       FROM trips AS trip
       WHERE booking.trip_id = trip.id
         AND booking.paid_by = $1
         AND trip.owner_id <> $1`,
      [user.id],
    );
    await client.query(
      `UPDATE trip_location_selections AS selection
       SET added_by = trip.owner_id
       FROM trips AS trip
       WHERE selection.trip_id = trip.id
         AND selection.added_by = $1
         AND trip.owner_id <> $1`,
      [user.id],
    );
    await client.query("UPDATE messages SET deleted_by = NULL WHERE deleted_by = $1", [user.id]);
    await client.query("UPDATE messages SET user_avatar = NULL WHERE user_id = $1", [user.id]);

    await revokeShareLinksOfMemberInTx(client, user.id);

    // Remove membership in every surviving trip, not only trips the user owned.
    await client.query("DELETE FROM trip_members WHERE user_id = $1", [user.id]);
    for (const { trip_id: tripId, membership_id: membershipId } of memberships.rows) {
      leftTripIds.push(tripId);
      const changed = await releaseMemberPlacesInTx(client, { tripId, membershipId, actorUserId: null });
      if (changed) changedTripIds.push(tripId);
    }
    await client.query("DELETE FROM friendships WHERE user_id = $1 OR friend_id = $1", [user.id]);
    // Friend invitations carry the person's name and address, and so do the notices about them.
    await client.query(
      `WITH removed AS (
         DELETE FROM friend_invites
         WHERE inviter_id = $1 OR invitee_id = $1 OR lower(invitee_email) = lower($2)
         RETURNING token
       )
       DELETE FROM user_notifications AS notice
       USING removed
       WHERE notice.id IN ('friend-request:' || removed.token, 'friend-request-accepted:' || removed.token)`,
      [user.id, user.email],
    );
    await client.query("DELETE FROM trip_personal_budgets WHERE user_id = $1", [user.id]);
    await client.query("DELETE FROM refresh_tokens WHERE user_id = $1", [user.id]);
    await client.query("DELETE FROM user_notifications WHERE user_id = $1", [user.id]);
    await client.query("DELETE FROM users WHERE id = $1", [user.id]);
  });
  await removeUnusedAvatarFile(user.avatar);

  for (const tripId of changedTripIds) hub.broadcast(tripId, { type: "activity_selections_updated", tripId });
  // The same messages as for a member who leaves: open pages show the people and the organizer of now.
  for (const tripId of leftTripIds) {
    hub.broadcast(tripId, { type: "member_left", userId: user.id });
    hub.disconnectUser(tripId, user.id, "You left the trip");
  }
  res.json({ ok: true, message: "Аккаунт удалён" });
});

const oauthSchema = z.object({
  provider: z.enum(["google", "apple", "telegram"]),
  providerId: z.string().min(1),
  email: z.string().email(),
  /** The provider's own statement about the address. Google always makes one; only a client of the previous release leaves it out. */
  emailVerified: z.boolean().optional(),
  name: z.string(),
  avatar: z.string().nullish(),
});

function hasCorruptedDisplayName(value: unknown): boolean {
  if (typeof value !== "string") return true;
  const text = value.trim();
  if (!text) return true;
  return /^\?+(?:\s+\?+)*$/.test(text);
}

function requireOAuthService(req: Request, res: Response, next: NextFunction) {
  const supplied = req.header("x-service-token") ?? "";
  const expected = process.env.SERVICE_TOKEN ?? "";
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  if (!expected || left.length !== right.length || !timingSafeEqual(left, right)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

authRouter.post("/oauth", requireOAuthService, async (req, res) => {
  try {
    const parsed = oauthSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });
    const { provider, providerId, avatar } = parsed.data;
    const email = parsed.data.email.trim().toLowerCase();
    const name = shortDisplayName(parsed.data.name.trim()) || shortDisplayName(email.split("@")[0]!);

    let user = await queryOne<UserRow>(
      "SELECT * FROM users WHERE oauth_provider = $1 AND oauth_id = $2",
      [provider, providerId]
    );

    if (!user) {
      if (parsed.data.emailVerified === false) {
        return res.status(403).json({ error: "The provider has not confirmed this email", code: "OAUTH_EMAIL_UNVERIFIED" });
      }
      const byEmail = await queryOne<UserRow>("SELECT * FROM users WHERE lower(email) = $1", [email]);
      if (byEmail) {
        await query(
          "UPDATE users SET oauth_provider = $1, oauth_id = $2, updated_at = now() WHERE id = $3",
          [provider, providerId, byEmail.id]
        );
        user = byEmail;
      } else {
        const id = uuid();
        const seedAvatar = avatar || defaultAvatar(id);
        const defaults = buildRegistrationDefaults(name, email, seedAvatar, statedMessageLocale(req.get("accept-language")));
        await query(
          `INSERT INTO users (
             id, email, password_hash, name, avatar, is_verified, oauth_provider, oauth_id,
             profile_json, notifications_json, privacy_json, billing_json, security_json,
             profile_complete, onboarding_step,
             created_at, updated_at
           ) VALUES ($1, $2, '', $3, $4, true, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb, false, 0, now(), now())`,
          [
            id,
            email,
            name,
            seedAvatar,
            provider,
            providerId,
            JSON.stringify(defaults.profile_json),
            JSON.stringify(defaults.notifications_json),
            JSON.stringify(defaults.privacy_json),
            JSON.stringify(defaults.billing_json),
            JSON.stringify(defaults.security_json),
          ]
        );
        user = await queryOne<UserRow>("SELECT * FROM users WHERE id = $1", [id]);
      }
    }

    if (!user) return res.status(500).json({ error: "Failed to resolve user" });

    let passwordCleared = false;
    if (!user.is_verified && parsed.data.emailVerified !== false && user.email.toLowerCase() === email) {
      // The provider vouches for the mailbox, which confirms the account like a code does.
      ({ passwordCleared } = await completeEmailVerification(user.id));
      user = (await queryOne<UserRow>("SELECT * FROM users WHERE id = $1", [user.id])) ?? user;
    }

    if (hasCorruptedDisplayName(user.name)) {
      await query(
        `UPDATE users
         SET name = $1, avatar = COALESCE($2, avatar), updated_at = now()
         WHERE id = $3`,
        [name, avatar || null, user.id]
      );
      user = (await queryOne<UserRow>("SELECT * FROM users WHERE id = $1", [user.id])) ?? user;
    }

    const tokens = await issueTokens(user);
    res.json({ user: publicUser(user), ...tokens, passwordCleared });
  } catch (err) {
    console.error("[auth] oauth failed", err);
    res.status(503).json({ error: "Auth service temporarily unavailable" });
  }
});
