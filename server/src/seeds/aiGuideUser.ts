import { query } from "../db.js";
import {
  AI_GUIDE_USER_EMAIL,
  AI_GUIDE_USER_ID,
  AI_GUIDE_USER_NAME,
} from "../constants/aiGuide.js";

/** No password matches it: nobody signs in as the assistant. */
const NO_PASSWORD = "!";

/** Alesya messages reference users(id) — ensure the internal AI account exists. */
export async function ensureAiGuideUser(): Promise<void> {
  const accounts = await query<{ id: string; own: boolean }>(
    "SELECT id, id = $1 AS own FROM users WHERE id = $1 OR lower(email) = lower($2)",
    [AI_GUIDE_USER_ID, AI_GUIDE_USER_EMAIL]
  );
  for (const { id } of accounts) {
    await query(
      `UPDATE users SET name = $1, is_verified = true, password_hash = $2, updated_at = now() WHERE id = $3`,
      [AI_GUIDE_USER_NAME, NO_PASSWORD, id]
    );
    await query("DELETE FROM refresh_tokens WHERE user_id = $1", [id]);
  }
  if (accounts.some((account) => account.own)) return;
  if (accounts[0]) {
    throw new Error(
      `INTERNAL_AI_USER_ID is ${AI_GUIDE_USER_ID}, but the account of Alesya is stored as ${accounts[0].id}: ` +
      "set INTERNAL_AI_USER_ID to the stored id, otherwise her messages and places cannot be saved"
    );
  }

  await query(
    `INSERT INTO users (id, email, name, password_hash, is_verified, created_at, updated_at)
     VALUES ($1, $2, $3, $4, true, now(), now())`,
    [AI_GUIDE_USER_ID, AI_GUIDE_USER_EMAIL, AI_GUIDE_USER_NAME, NO_PASSWORD]
  );
  console.log(`[seed] AI guide user ${AI_GUIDE_USER_NAME} (${AI_GUIDE_USER_ID}) ensured`);
}
