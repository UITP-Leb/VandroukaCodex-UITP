import { createHash } from "node:crypto";
import type { DbClient } from "../db.js";
import { query } from "../db.js";
import { uuid } from "../lib/ids.js";

export type NoticeKind = "trip-invite" | "friend-request";
export type NoticeDecision =
  | { state: "granted"; id: string }
  /** This person has already received the same kind of letter from the same sender. */
  | { state: "repeated" }
  | { state: "limited" };

const PER_SENDER_AND_HOUR = 30;
const PER_SENDER_AND_DAY = 60;
/** All senders together. */
const PER_RECIPIENT_AND_DAY = 10;
const PER_PAIR_AND_DAY: Record<NoticeKind, number> = { "trip-invite": 3, "friend-request": 1 };

/** Browser suites invite far more often than a person does; honoured in QA only. */
function qaLimit(): number | null {
  const limit = process.env.APP_ENV === "qa" ? Number(process.env.QA_AUTH_ATTEMPTS) : NaN;
  return limit > 0 ? limit : null;
}

/**
 * Asks for one letter to an address the sender typed. The letter leaves from the mailbox of the
 * site, which also carries sign-in codes, so nobody may send without a bound. Call it inside the
 * transaction that creates the invitation: parallel requests of one sender wait for each other.
 */
export async function reserveNotice(
  client: DbClient,
  notice: { kind: NoticeKind; senderId: string; email: string },
): Promise<NoticeDecision> {
  const recipient = createHash("sha256").update(notice.email.trim().toLowerCase()).digest("hex");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`outgoing-notice:${notice.senderId}`]);
  await client.query(
    `DELETE FROM outgoing_notices WHERE id IN (
       SELECT id FROM outgoing_notices WHERE created_at <= now() - interval '1 day' FOR UPDATE SKIP LOCKED
     )`,
  );
  const { rows } = await client.query<{ hour: number; day: number; pair: number; recipient: number }>(
    `SELECT count(*) FILTER (WHERE sender_id = $1 AND created_at > now() - interval '1 hour')::int AS hour,
            count(*) FILTER (WHERE sender_id = $1)::int AS day,
            count(*) FILTER (WHERE sender_id = $1 AND recipient_hash = $2 AND kind = $3 AND NOT delivery_failed)::int AS pair,
            count(*) FILTER (WHERE recipient_hash = $2 AND NOT delivery_failed)::int AS recipient
     FROM outgoing_notices
     WHERE created_at > now() - interval '1 day' AND (sender_id = $1 OR recipient_hash = $2)`,
    [notice.senderId, recipient, notice.kind],
  );
  const used = rows[0]!;
  const qa = qaLimit();
  if (used.pair >= (qa ?? PER_PAIR_AND_DAY[notice.kind])) return { state: "repeated" };
  if (
    used.hour >= (qa ?? PER_SENDER_AND_HOUR)
    || used.day >= (qa ?? PER_SENDER_AND_DAY)
    || used.recipient >= (qa ?? PER_RECIPIENT_AND_DAY)
  ) return { state: "limited" };

  const id = uuid();
  await client.query(
    "INSERT INTO outgoing_notices (id, kind, sender_id, recipient_hash) VALUES ($1, $2, $3, $4)",
    [id, notice.kind, notice.senderId, recipient],
  );
  return { state: "granted", id };
}

/** A letter that did not leave may be repeated to the same person; it still counts for the sender. */
export async function noticeFailed(id: string): Promise<void> {
  await query("UPDATE outgoing_notices SET delivery_failed = true WHERE id = $1", [id]).catch((error) => {
    console.warn("[notices] delivery state not saved", error);
  });
}
