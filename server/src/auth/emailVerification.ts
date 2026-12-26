import bcrypt from "bcryptjs";
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { pool, query, queryOne, withTransaction, type DbClient } from "../db.js";
import { uuid } from "../lib/ids.js";

export const EMAIL_VERIFICATION_CODE_TTL_MS =
  Math.max(1, Number(process.env.EMAIL_VERIFICATION_CODE_TTL_MINUTES ?? 15)) * 60 * 1000;

/** Wrong codes allowed per account within CODE_FAILURE_WINDOW. The e-mailed link keeps working. */
export const MAX_CODE_FAILURES = 10;
const CODE_FAILURE_WINDOW = "1 hour";
/** Each request sends a letter to a mailbox that may belong to someone else. */
export const MAX_EMAIL_CHANGES_PER_HOUR = 5;
/** How long an unconfirmed registration keeps its password. */
const REGISTRATION_LIFETIME = "1 day";

/** Credentials typed at registration, applied once the mailbox is confirmed. */
export type PendingCredentials = { passwordHash: string; name: string };

export type VerificationChallenge = { id: string; code: string; token: string; expires: string };

export function temporaryVerificationCode(): string | null {
  if (process.env.EMAIL_VERIFICATION_TEMPORARY_BYPASS !== "true") return null;
  const code = process.env.EMAIL_VERIFICATION_TEMPORARY_CODE?.trim() || "000000";
  return /^\d{6}$/.test(code) ? code : null;
}

function generateVerificationCode(allowTemporaryCode: boolean): string {
  const temporaryCode = allowTemporaryCode ? temporaryVerificationCode() : null;
  return temporaryCode ?? String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashVerificationCode(email: string, code: string): string {
  const secret = process.env.EMAIL_VERIFICATION_SECRET ?? process.env.JWT_SECRET ?? "dev-secret";
  return createHmac("sha256", secret)
    .update(`${email.trim().toLowerCase()}:${code.trim()}`)
    .digest("hex");
}

export function safeCompareHex(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Issues one more code. Codes issued earlier stay valid until they expire. */
export async function storeVerificationCode(
  userId: string,
  email: string,
  options: { allowTemporaryCode?: boolean; pending?: PendingCredentials } = {}
): Promise<VerificationChallenge> {
  const code = generateVerificationCode(options.allowTemporaryCode ?? false);
  const hash = hashVerificationCode(email, code);
  const challenge: VerificationChallenge = {
    id: uuid(),
    code,
    token: randomBytes(32).toString("hex"),
    expires: new Date(Date.now() + EMAIL_VERIFICATION_CODE_TTL_MS).toISOString(),
  };
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE users
       SET email_verification_token = $1,
           email_verification_code_hash = $2,
           email_verification_expires = $3,
           email_verification_sent_at = now(),
           updated_at = now()
       WHERE id = $4`,
      [challenge.token, hash, challenge.expires, userId]
    );
    await client.query(
      `INSERT INTO email_verification_challenges
         (id, user_id, token, code_hash, expires_at, pending_password_hash, pending_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [challenge.id, userId, challenge.token, hash, challenge.expires, options.pending?.passwordHash ?? null, options.pending?.name ?? null]
    );
    await client.query(
      `DELETE FROM email_verification_challenges
       WHERE user_id = $1
         AND (expires_at < now() - interval '${REGISTRATION_LIFETIME}' OR consumed_at < now() - interval '1 day')`,
      [userId]
    );
  });
  return challenge;
}

/**
 * Prepares a change of the account address. Nothing changes until the link sent
 * to the new mailbox is opened by the signed-in owner of the account. Returns
 * null when the account asked for too many letters within an hour.
 */
export async function storeEmailChange(userId: string, newEmail: string): Promise<string | null> {
  const token = randomBytes(32).toString("hex");
  return withTransaction(async (client) => {
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const recent = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM email_verification_challenges
       WHERE user_id = $1 AND pending_email IS NOT NULL AND created_at > now() - interval '1 hour'`,
      [userId]
    );
    if (recent.rows[0]!.count >= MAX_EMAIL_CHANGES_PER_HOUR) return null;
    // Only the last requested address can be confirmed.
    await cancelEmailChange(userId, client);
    await client.query(
      `INSERT INTO email_verification_challenges (id, user_id, token, code_hash, expires_at, pending_email)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      // The message carries no code, so the stored hash matches none.
      [uuid(), userId, token, randomBytes(32).toString("hex"), new Date(Date.now() + EMAIL_VERIFICATION_CODE_TTL_MS).toISOString(), newEmail]
    );
    return token;
  });
}

export async function cancelEmailChange(userId: string, client: Pick<DbClient, "query"> = pool): Promise<void> {
  await client.query(
    `UPDATE email_verification_challenges
     SET consumed_at = now()
     WHERE user_id = $1 AND pending_email IS NOT NULL AND consumed_at IS NULL`,
    [userId]
  );
}

/** Credentials of the registration a browser made, to repeat them in the next message it asks for. */
export async function findRegistration(userId: string, registrationId: string | undefined): Promise<PendingCredentials | undefined> {
  if (!registrationId) return undefined;
  const row = await queryOne<{ pending_password_hash: string; pending_name: string }>(
    `SELECT pending_password_hash, pending_name
     FROM email_verification_challenges
     WHERE user_id = $1
       AND id::text = $2
       AND pending_password_hash IS NOT NULL
       AND consumed_at IS NULL
       AND created_at > now() - interval '${REGISTRATION_LIFETIME}'`,
    [userId, registrationId]
  );
  return row && { passwordHash: row.pending_password_hash, name: row.pending_name };
}

/** Credentials of an unconfirmed registration made with this password, if there is one. */
export async function findPendingRegistration(userId: string, password: string): Promise<PendingCredentials | null> {
  const rows = await query<{ pending_password_hash: string; pending_name: string }>(
    `SELECT pending_password_hash, pending_name
     FROM email_verification_challenges
     WHERE user_id = $1
       AND pending_password_hash IS NOT NULL
       AND consumed_at IS NULL
       AND created_at > now() - interval '${REGISTRATION_LIFETIME}'
     ORDER BY created_at DESC
     LIMIT 5`,
    [userId]
  );
  for (const row of rows) {
    if (await bcrypt.compare(password, row.pending_password_hash)) {
      return { passwordHash: row.pending_password_hash, name: row.pending_name };
    }
  }
  return null;
}

/** Reserves one attempt before the code is compared, so parallel guesses are counted too. */
export async function reserveCodeAttempt(userId: string): Promise<boolean> {
  const row = await queryOne<{ email_code_failures: number }>(
    `UPDATE users
     SET email_code_failures = CASE
           WHEN email_code_failures_since > now() - interval '${CODE_FAILURE_WINDOW}' THEN email_code_failures + 1
           ELSE 1
         END,
         email_code_failures_since = CASE
           WHEN email_code_failures_since > now() - interval '${CODE_FAILURE_WINDOW}' THEN email_code_failures_since
           ELSE now()
         END
     WHERE id = $1
       AND NOT (
         email_code_failures >= $2
         AND COALESCE(email_code_failures_since > now() - interval '${CODE_FAILURE_WINDOW}', false)
       )
     RETURNING email_code_failures`,
    [userId, MAX_CODE_FAILURES]
  );
  return Boolean(row);
}

/** The address was taken by another account while its confirmation was on the way. */
export class EmailTakenError extends Error {}

/**
 * Marks the mailbox as confirmed. The account takes the credentials of the
 * registration made in this browser (`registrationId`) or, for a link opened
 * elsewhere, of the registration that sent the message (`challengeId`). Without
 * either, the stored password was never tied to this mailbox: it is dropped,
 * and the owner sets one through "Forgot password".
 */
export async function completeEmailVerification(
  userId: string,
  source: { registrationId?: string; challengeId?: string } = {}
): Promise<{ passwordCleared: boolean }> {
  return withTransaction(async (client) => {
    let passwordCleared = false;
    const user = await client.query<{ is_verified: boolean; password_hash: string }>(
      "SELECT is_verified, password_hash FROM users WHERE id = $1 FOR UPDATE",
      [userId]
    );
    if (!user.rows[0]) return { passwordCleared };

    if (!user.rows[0].is_verified) {
      const registration = await client.query<{ pending_password_hash: string; pending_name: string }>(
        `SELECT pending_password_hash, pending_name
         FROM email_verification_challenges
         WHERE user_id = $1
           AND id::text = ANY($2::text[])
           AND pending_password_hash IS NOT NULL
           AND consumed_at IS NULL
           AND created_at > now() - interval '${REGISTRATION_LIFETIME}'
         ORDER BY (id::text = $3) DESC
         LIMIT 1`,
        [userId, [source.registrationId, source.challengeId].filter(Boolean), source.registrationId ?? ""]
      );
      const pending = registration.rows[0];
      if (pending) {
        await client.query("UPDATE users SET password_hash = $1, name = $2 WHERE id = $3", [
          pending.pending_password_hash,
          pending.pending_name,
          userId,
        ]);
      } else {
        await client.query("UPDATE users SET password_hash = '' WHERE id = $1", [userId]);
        passwordCleared = Boolean(user.rows[0].password_hash);
      }
      // Sessions opened under the previous credentials end here.
      await client.query("DELETE FROM refresh_tokens WHERE user_id = $1", [userId]);
    }

    const change = await client.query<{ pending_email: string }>(
      `SELECT pending_email
       FROM email_verification_challenges
       WHERE user_id = $1 AND id::text = $2 AND pending_email IS NOT NULL AND consumed_at IS NULL`,
      [userId, source.challengeId ?? ""]
    );
    const newEmail = change.rows[0]?.pending_email;
    if (newEmail) {
      const taken = await client.query("SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2", [newEmail, userId]);
      if (taken.rowCount) throw new EmailTakenError();
      // A reset link sent to the previous mailbox must not outlive the change.
      await client.query("UPDATE users SET email = $1, reset_token = NULL, reset_expires = NULL WHERE id = $2", [newEmail, userId]);
    }

    await client.query(
      `UPDATE email_verification_challenges
       SET consumed_at = COALESCE(consumed_at, now()),
           pending_password_hash = NULL,
           pending_name = NULL
       WHERE user_id = $1
         -- Signing in with a code must not cancel a change of address that is still on its way.
         AND (pending_email IS NULL OR $2::boolean)`,
      [userId, Boolean(newEmail)]
    );
    await client.query(
      `UPDATE users
       SET is_verified = true,
           email_verification_token = NULL,
           email_verification_code_hash = NULL,
           email_verification_expires = NULL,
           email_verification_sent_at = NULL,
           email_code_failures = 0,
           email_code_failures_since = NULL,
           updated_at = now()
       WHERE id = $1`,
      [userId]
    );
    return { passwordCleared };
  });
}
