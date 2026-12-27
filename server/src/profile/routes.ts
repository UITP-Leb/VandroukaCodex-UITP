import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { query, queryOne, withTransaction } from "../db.js";
import { MAX_DISPLAY_NAME_LENGTH } from "../auth/displayName.js";
import { EMAIL_VERIFICATION_CODE_TTL_MS, storeEmailChange } from "../auth/emailVerification.js";
import { requireAuth, type AuthedRequest } from "../auth/middleware.js";
import { emailDeliveryError, shouldVerifyEmail } from "../auth/routes.js";
import { emailSupportAddress, isEmailDeliveryConfigured, sendMail } from "../lib/email.js";
import { uuid } from "../lib/ids.js";
import { actionEmailHtml, emailChangeCopy, userMessageLocale } from "../lib/publicMessageCopy.js";
import { publicFrontendUrl } from "../lib/publicUrl.js";
import {
  DEFAULT_BILLING,
  DEFAULT_NOTIFICATIONS,
  DEFAULT_PRIVACY,
  DEFAULT_PROFILE_FIELDS,
  DEFAULT_SECURITY,
  mergeProfileSection,
  notificationEnabled,
} from "./defaults.js";
import { hasRequiredProfileFields, isProfileSetupComplete } from "./completion.js";
import type { ProfileRow } from "./types.js";

export const profileRouter = Router();
profileRouter.use(requireAuth);

function mapNotificationPreferences(stored: Record<string, unknown> | null | undefined) {
  const enabled = (key: keyof typeof DEFAULT_NOTIFICATIONS) => notificationEnabled(stored, key);

  return {
    email: enabled("email"),
    push: enabled("push"),
    tripReminders: enabled("tripReminders"),
    friendInvites: enabled("friendInvites"),
    alesyaSuggestions: enabled("alesyaSuggestions"),
  };
}

function mapProfile(row: ProfileRow) {
  const storedProfile = row.profile_json ?? {};
  const security = mergeProfileSection(DEFAULT_SECURITY, row.security_json);

  const mergedProfile = mergeProfileSection(DEFAULT_PROFILE_FIELDS, storedProfile);

  return {
    profile: {
      ...mergedProfile,
      // Canonical identity fields live in users.*. Keep stale values that may
      // remain in legacy profile_json from overriding a newly uploaded avatar
      // or updated account identity.
      name: row.name,
      email: row.email,
      avatar: row.avatar ?? "",
    },
    notifications: mapNotificationPreferences(row.notifications_json),
    privacy: mergeProfileSection(DEFAULT_PRIVACY, row.privacy_json),
    billing: mergeProfileSection(DEFAULT_BILLING, row.billing_json),
    security: {
      ...security,
      emailVerified: row.is_verified,
      hasPassword: row.has_password,
    },
    supportTickets: Array.isArray(row.support_tickets_json) ? row.support_tickets_json : [],
    deletedAt: row.deleted_at,
    profileComplete: isProfileSetupComplete(row),
    onboardingStep: row.onboarding_step ?? 0,
  };
}

async function getProfile(userId: string) {
  return queryOne<ProfileRow>(
    `SELECT id, email, name, avatar, is_verified, profile_complete, onboarding_step,
            profile_json, notifications_json, privacy_json,
            billing_json, security_json, support_tickets_json, deleted_at,
            COALESCE(password_hash, '') <> '' AS has_password
     FROM users WHERE id = $1`,
    [userId]
  );
}

profileRouter.get("/", async (req: AuthedRequest, res) => {
  const row = await getProfile(req.user!.sub);
  if (!row) return res.status(404).json({ error: "User not found" });
  res.json(mapProfile(row));
});

profileRouter.get("/export", async (req: AuthedRequest, res) => {
  const row = await getProfile(req.user!.sub);
  if (!row) return res.status(404).json({ error: "User not found" });
  const payload = mapProfile(row);
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Disposition", 'attachment; filename="vandrouka-profile.json"');
  res.send(
    JSON.stringify(
      {
        profile: payload.profile,
        billing: payload.billing,
        notifications: payload.notifications,
        privacy: payload.privacy,
        supportTickets: payload.supportTickets,
        exportedAt: new Date().toISOString(),
      },
      null,
      2
    )
  );
});

/** Sends the link that makes the new address the account's own. */
async function sendEmailChangeLink(newEmail: string, token: string, profileJson: unknown, requestLanguage?: string) {
  const url = `${publicFrontendUrl()}/verify-email?token=${encodeURIComponent(token)}`;
  const copy = emailChangeCopy(userMessageLocale(profileJson, requestLanguage), url, Math.round(EMAIL_VERIFICATION_CODE_TTL_MS / 60000));
  return sendMail({ to: newEmail, subject: copy.subject, text: copy.text, html: actionEmailHtml(copy.subject, copy.intro, copy.action, url) });
}

/**
 * Other keys are dropped without an error: open tabs of an older release still
 * send the whole profile. The picture changes only through /uploads/avatar and
 * support requests only through /profile/support.
 */
const profilePatchSchema = z.object({
  profile: z.object({
    name: z.string().trim().max(MAX_DISPLAY_NAME_LENGTH),
    email: z.unknown(),
    cover: z.string().max(2000),
    bio: z.string().max(2000),
    homeCity: z.string().max(120),
    language: z.string().max(20),
    timezone: z.string().max(80),
  }).partial().optional(),
  notifications: z.object({
    email: z.boolean(),
    push: z.boolean(),
    tripReminders: z.boolean(),
    friendInvites: z.boolean(),
    alesyaSuggestions: z.boolean(),
  }).partial().optional(),
  privacy: z.object({
    profileVisibility: z.enum(["Public", "Friends", "Private"]),
    sharedTripsVisibility: z.enum(["Friends", "Invite-only", "Private"]),
    friendDiscovery: z.boolean(),
    analytics: z.boolean(),
  }).partial().optional(),
  deletedAt: z.string().nullable().optional(),
});

profileRouter.patch("/", async (req: AuthedRequest, res) => {
  if (req.body && typeof req.body === "object" && "billing" in req.body) {
    return res.status(403).json({ error: "Billing state is read-only and managed by the payment service", code: "BILLING_READ_ONLY" });
  }
  const parsed = profilePatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });
  const d = parsed.data;

  const nextName = d.profile?.name || null;
  const emailSpecified = Boolean(d.profile && Object.prototype.hasOwnProperty.call(d.profile, "email"));
  let nextEmail: string | null = null;
  if (emailSpecified) {
    const parsedEmail = z.string().trim().email().max(254).safeParse(d.profile?.email);
    if (!parsedEmail.success) {
      return res.status(400).json({ error: "Введите корректный email", code: "INVALID_EMAIL" });
    }
    nextEmail = parsedEmail.data.toLowerCase();
  }

  const currentIdentity = await queryOne<{ email: string; profile_json: unknown }>(
    "SELECT email, profile_json FROM users WHERE id = $1",
    [req.user!.sub]
  );
  if (!currentIdentity) return res.status(404).json({ error: "User not found" });
  const emailChanged = nextEmail !== null && nextEmail.toLowerCase() !== currentIdentity.email.toLowerCase();

  if (nextEmail) {
    const conflict = await queryOne<{ id: string }>(
      "SELECT id FROM users WHERE lower(email) = lower($1) AND id <> $2",
      [nextEmail, req.user!.sub]
    );
    if (conflict) return res.status(409).json({ error: "Email already in use" });
  }

  // Until the owner of the new mailbox agrees, the account keeps its address and
  // the sign-in that goes with it.
  const confirmEmailChange = emailChanged && shouldVerifyEmail();
  if (confirmEmailChange) {
    if (!isEmailDeliveryConfigured()) return emailDeliveryError(res);
    const token = await storeEmailChange(req.user!.sub, nextEmail!);
    if (!token) return res.status(429).json({ error: "Too many attempts, try again later", code: "EMAIL_CHANGE_RATE_LIMITED" });
    const sent = await sendEmailChangeLink(nextEmail!, token, currentIdentity.profile_json, req.get("accept-language")).catch((err) => {
      console.error("[profile] email change letter failed:", err);
      return false;
    });
    if (!sent) return emailDeliveryError(res);
  }

  const { name: _name, email: _email, ...profilePatch } = d.profile ?? {};

  await withTransaction(async (client) => {
    await client.query(
      `UPDATE users SET
         name = COALESCE($1, name),
         email = CASE WHEN $2::boolean THEN $3 ELSE email END,
         profile_json = profile_json || $4::jsonb,
         notifications_json = notifications_json || $5::jsonb,
         privacy_json = privacy_json || $6::jsonb,
         deleted_at = CASE WHEN $7::timestamptz IS NULL AND $8::boolean THEN NULL WHEN $7::timestamptz IS NULL THEN deleted_at ELSE $7::timestamptz END,
         is_verified = CASE WHEN $9::boolean THEN false ELSE is_verified END,
         email_verification_token = CASE WHEN $9::boolean THEN NULL ELSE email_verification_token END,
         email_verification_code_hash = CASE WHEN $9::boolean THEN NULL ELSE email_verification_code_hash END,
         email_verification_expires = CASE WHEN $9::boolean THEN NULL ELSE email_verification_expires END,
         email_verification_sent_at = CASE WHEN $9::boolean THEN NULL ELSE email_verification_sent_at END,
         updated_at = now()
       WHERE id = $10`,
      [
        nextName,
        emailSpecified && !confirmEmailChange,
        nextEmail,
        JSON.stringify(profilePatch),
        JSON.stringify(d.notifications ?? {}),
        JSON.stringify(d.privacy ?? {}),
        d.deletedAt ? d.deletedAt : null,
        d.deletedAt === null,
        emailChanged && !confirmEmailChange,
        req.user!.sub,
      ]
    );
    if (emailChanged && !confirmEmailChange) {
      await client.query("DELETE FROM email_verification_challenges WHERE user_id = $1", [req.user!.sub]);
    }
  });

  const row = await getProfile(req.user!.sub);
  if (!row) return res.status(404).json({ error: "User not found" });
  res.json({ ...mapProfile(row), ...(confirmEmailChange ? { pendingEmail: nextEmail } : {}) });
});

const SUPPORT_REQUESTS_PER_HOUR = 10;
const supportRequestLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: SUPPORT_REQUESTS_PER_HOUR,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req as AuthedRequest).user!.sub,
  message: { error: "Too many attempts, try again later", code: "SUPPORT_RATE_LIMITED" },
});

const supportRequestSchema = z.object({
  type: z.enum(["Bug report", "Contact support", "Feedback"]),
  message: z.string().trim().min(8).max(4000),
});

/** The request counts as created only after the team's mailbox accepted it. */
profileRouter.post("/support", supportRequestLimit, async (req: AuthedRequest, res) => {
  const parsed = supportRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });
  const { type, message } = parsed.data;
  const row = await getProfile(req.user!.sub);
  if (!row) return res.status(404).json({ error: "User not found" });

  if (isEmailDeliveryConfigured()) {
    const subject = { "Bug report": "Сообщение об ошибке", "Contact support": "Вопрос", Feedback: "Отзыв" }[type];
    const sent = await sendMail({
      to: emailSupportAddress(),
      replyTo: row.email,
      subject: `[Поддержка] ${subject}`,
      text: `Имя: ${row.name}\nEmail: ${row.email}\nID: ${row.id}\n\n${message}`,
    });
    if (!sent) return res.status(503).json({ error: "Не удалось отправить сообщение. Попробуйте позже.", code: "SUPPORT_SEND_FAILED" });
  } else if (process.env.NODE_ENV === "production") {
    return res.status(503).json({ error: "Почтовый сервис временно недоступен", code: "SUPPORT_SEND_FAILED" });
  } else {
    console.log("[support] (dev, no email transport)", { type, message: message.slice(0, 120) });
  }

  const ticket = { id: `ticket-${uuid()}`, type, message, createdAt: new Date().toISOString(), status: "Open" };
  await query(
    `UPDATE users SET
       support_tickets_json = $1::jsonb || CASE WHEN jsonb_typeof(support_tickets_json) = 'array' THEN support_tickets_json ELSE '[]'::jsonb END,
       updated_at = now()
     WHERE id = $2`,
    [JSON.stringify([ticket]), row.id]
  );
  const updated = await getProfile(row.id);
  res.status(201).json({ supportTickets: updated ? mapProfile(updated).supportTickets : [ticket] });
});

profileRouter.post("/reset", async (req: AuthedRequest, res) => {
  const row = await getProfile(req.user!.sub);
  if (!row) return res.status(404).json({ error: "User not found" });

  await query(
    `UPDATE users SET
       profile_json = $1::jsonb,
       notifications_json = $2::jsonb,
       privacy_json = $3::jsonb,
       billing_json = $4::jsonb,
       security_json = $5::jsonb,
       support_tickets_json = '[]'::jsonb,
       deleted_at = NULL,
       updated_at = now()
     WHERE id = $6`,
    [
      JSON.stringify({
        ...DEFAULT_PROFILE_FIELDS,
        name: row.name,
        email: row.email,
        avatar: row.avatar ?? "",
      }),
      JSON.stringify(DEFAULT_NOTIFICATIONS),
      JSON.stringify(DEFAULT_PRIVACY),
      JSON.stringify(DEFAULT_BILLING),
      JSON.stringify(DEFAULT_SECURITY),
      req.user!.sub,
    ]
  );

  const updated = await getProfile(req.user!.sub);
  if (!updated) return res.status(404).json({ error: "User not found" });
  res.json(mapProfile(updated));
});

const onboardingSchema = z.object({
  step: z.number().int().min(0).max(4),
});

profileRouter.patch("/onboarding", async (req: AuthedRequest, res) => {
  const parsed = onboardingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });

  await query("UPDATE users SET onboarding_step = $1, updated_at = now() WHERE id = $2", [
    parsed.data.step,
    req.user!.sub,
  ]);

  const row = await getProfile(req.user!.sub);
  if (!row) return res.status(404).json({ error: "User not found" });
  res.json(mapProfile(row));
});

profileRouter.post("/complete", async (req: AuthedRequest, res) => {
  const row = await getProfile(req.user!.sub);
  if (!row) return res.status(404).json({ error: "User not found" });
  if (!hasRequiredProfileFields(row)) {
    return res.status(400).json({ error: "Profile is incomplete" });
  }

  await query(
    "UPDATE users SET profile_complete = true, onboarding_step = 4, updated_at = now() WHERE id = $1",
    [req.user!.sub]
  );

  const updated = await getProfile(req.user!.sub);
  if (!updated) return res.status(404).json({ error: "User not found" });
  res.json(mapProfile(updated));
});
