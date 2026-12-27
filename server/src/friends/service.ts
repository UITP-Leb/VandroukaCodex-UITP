import { query } from "../db.js";
import { recomputeSharedCountsForUser } from "./sharedCount.js";

export async function ensureFriendship(
  userId: string,
  friendId: string,
  note = "Travel buddy"
): Promise<boolean> {
  if (!userId || !friendId || userId === friendId) return false;

  const rows = await query<{ user_id: string; friend_id: string }>(
    `INSERT INTO friendships (user_id, friend_id, note)
     VALUES ($1, $2, $3), ($2, $1, $3)
     ON CONFLICT (user_id, friend_id) DO NOTHING
     RETURNING user_id, friend_id`,
    [userId, friendId, note]
  );

  try {
    await Promise.all([
      recomputeSharedCountsForUser(userId),
      recomputeSharedCountsForUser(friendId),
    ]);
  } catch (err) {
    console.warn("[friends] mutual-friend count recompute failed:", err);
  }

  return rows.length > 0;
}

/**
 * Closes the waiting requests between two people who are friends now, whoever sent them, and
 * marks the notices about them as read.
 */
export async function closeFriendRequests(
  first: { id: string; email: string },
  second: { id: string; email: string }
): Promise<void> {
  for (const [inviter, invitee] of [[first, second], [second, first]] as const) {
    const closed = await query<{ token: string }>(
      `UPDATE friend_invites
       SET status = 'accepted', accepted_by = $1, accepted_at = now(), responded_at = now()
       WHERE status = 'pending' AND inviter_id = $2
         AND (invitee_id::text = $3 OR lower(invitee_email) = lower($4))
       RETURNING token`,
      [invitee.id, inviter.id, invitee.id, invitee.email]
    );
    if (closed.length === 0) continue;
    await query(
      `UPDATE user_notifications SET read_at = COALESCE(read_at, now())
       WHERE id = ANY($1::text[])`,
      [closed.map(({ token }) => `friend-request:${token}`)]
    );
  }
}
