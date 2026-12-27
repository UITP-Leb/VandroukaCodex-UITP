import { createHash, createHmac, randomBytes } from "node:crypto";
import type { DbClient } from "../db.js";
import { query, queryOne, withTransaction } from "../db.js";
import { uuid } from "../lib/ids.js";
import { reserveNotice } from "../notifications/outgoingNotices.js";
import { revokeShareLinksOfTripInTx } from "./shareService.js";

export const GROUP_MEMBER_LIMIT = 8;
export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export type GroupStatus = "active" | "closed" | "archived";
export type InviteStatus = "pending" | "accepted" | "declined" | "revoked" | "expired";

export class GroupServiceError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409 | 429,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export function normalizeInviteEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateInviteToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * The token of an invitation without an address. It is computed, not stored: an unused link can
 * be handed out again, while the database still knows nothing but its hash.
 */
export function inviteLinkToken(inviteId: string): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is required for invitation links");
  return createHmac("sha256", secret).update(`trip-invite-link:v1:${inviteId}`).digest("base64url");
}

export function effectiveInviteStatus(
  status: InviteStatus,
  expiresAt: string | Date,
  now = Date.now()
): InviteStatus {
  return status === "pending" && new Date(expiresAt).getTime() <= now ? "expired" : status;
}

export function capacityIsBlocked(accepted: number, reserved: number): boolean {
  return accepted + reserved >= GROUP_MEMBER_LIMIT;
}

type LockedTrip = {
  id: string;
  owner_id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  group_status: GroupStatus;
  workspace_mode: "solo" | "group";
};

type InviteRow = {
  id: string;
  trip_id: string;
  email: string | null;
  status: InviteStatus;
  expires_at: string;
  accepted_by: string | null;
  responded_by: string | null;
};

async function lockTrip(client: DbClient, tripId: string): Promise<LockedTrip> {
  const result = await client.query<LockedTrip>(
    `SELECT id, owner_id, name, start_date, end_date, group_status, workspace_mode
     FROM trips WHERE id = $1 FOR UPDATE`,
    [tripId]
  );
  const trip = result.rows[0];
  if (!trip) throw new GroupServiceError(404, "TRIP_NOT_FOUND", "Trip not found");
  return trip;
}

function assertOrganizer(trip: LockedTrip, actorId: string): void {
  if (trip.owner_id !== actorId) {
    throw new GroupServiceError(403, "ORGANIZER_REQUIRED", "Only the organizer can manage the group");
  }
}

function assertActiveGroup(trip: LockedTrip): void {
  if (trip.group_status !== "active") {
    throw new GroupServiceError(409, "GROUP_READ_ONLY", "Group is closed and read-only");
  }
}

function assertGroupWorkspace(trip: LockedTrip): void {
  if (trip.workspace_mode !== "group") {
    throw new GroupServiceError(409, "INVITE_REVOKED", "This invite is no longer active");
  }
}

export async function auditGroupMutation(
  client: DbClient,
  input: {
    tripId: string;
    actorUserId?: string | null;
    actorKind?: "user" | "admin" | "system";
    actorRef?: string | null;
    eventType: string;
    targetRef?: string | null;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO trip_group_audit
       (trip_id, actor_user_id, actor_kind, actor_ref, event_type, target_ref, details_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      input.tripId,
      input.actorUserId ?? null,
      input.actorKind ?? "user",
      input.actorRef ?? input.actorUserId ?? null,
      input.eventType,
      input.targetRef ?? null,
      JSON.stringify(input.details ?? {}),
    ]
  );
}

async function expirePendingInvites(client: DbClient, tripId: string): Promise<number> {
  const expired = await client.query<{ id: string }>(
    `UPDATE trip_group_invites
     SET status = 'expired', responded_at = COALESCE(responded_at, now()), updated_at = now()
     WHERE trip_id = $1 AND status = 'pending' AND expires_at <= now()
     RETURNING id`,
    [tripId]
  );
  for (const invite of expired.rows) {
    await auditGroupMutation(client, {
      tripId,
      actorKind: "system",
      eventType: "invite.expired",
      targetRef: invite.id,
    });
  }
  return expired.rowCount ?? 0;
}

export async function groupCapacity(
  client: Pick<DbClient, "query">,
  tripId: string
): Promise<{ accepted: number; reserved: number; used: number; limit: number; blocked: boolean }> {
  const result = await client.query<{ accepted: string; reserved: string }>(
    `SELECT
       (SELECT COUNT(*)::text FROM trip_members WHERE trip_id = $1) AS accepted,
       (SELECT COUNT(*)::text FROM trip_group_invites
        WHERE trip_id = $1 AND status = 'pending' AND expires_at > now()) AS reserved`,
    [tripId]
  );
  const accepted = Number(result.rows[0]?.accepted ?? 0);
  const reserved = Number(result.rows[0]?.reserved ?? 0);
  return {
    accepted,
    reserved,
    used: accepted + reserved,
    limit: GROUP_MEMBER_LIMIT,
    blocked: capacityIsBlocked(accepted, reserved),
  };
}

export async function currentGroupCapacity(tripId: string) {
  return withTransaction((client) => groupCapacity(client, tripId));
}

export type CreatedInvite = {
  id: string;
  email: string | null;
  status: "pending" | "already_member" | "group_full" | "delivery_failed";
  /** Only a new or a renewed invitation has a token, and only that one is delivered. */
  token?: string;
  /** The counted letter, see reserveNotice. */
  noticeId?: string;
  expiresAt?: string;
};

/** Gives an unused link out again for its full lifetime: every new one would take a place in the group. */
async function renewInviteLink(client: DbClient, tripId: string, actorId: string): Promise<CreatedInvite | null> {
  const active = await client.query<{ id: string; token_hash: string }>(
    `SELECT id, token_hash FROM trip_group_invites
     WHERE trip_id = $1 AND email IS NULL AND status = 'pending'
     ORDER BY created_at DESC
     FOR UPDATE`,
    [tripId]
  );
  // A link with a random token cannot be repeated and stays as it is until it is used or expires.
  const link = active.rows.find((row) => hashInviteToken(inviteLinkToken(row.id)) === row.token_hash);
  if (!link) return null;
  const expiresAt = new Date(Date.now() + INVITE_LIFETIME_MS).toISOString();
  await client.query("UPDATE trip_group_invites SET expires_at = $1, updated_at = now() WHERE id = $2", [
    expiresAt,
    link.id,
  ]);
  await auditGroupMutation(client, { tripId, actorUserId: actorId, eventType: "invite.resent", targetRef: link.id });
  return { id: link.id, email: null, status: "pending", token: inviteLinkToken(link.id), expiresAt };
}

/** Counts the letter before anything changes, so a refusal leaves the link of an earlier letter valid. */
async function reserveInviteLetter(client: DbClient, actorId: string, email: string): Promise<string | null> {
  const notice = await reserveNotice(client, { kind: "trip-invite", senderId: actorId, email });
  return notice.state === "granted" ? notice.id : null;
}

function inviteLimitError(): GroupServiceError {
  return new GroupServiceError(429, "INVITE_RATE_LIMITED", "Too many invitations, try again later");
}

/**
 * Invites every address that still fits into the group and reports the others as `group_full`.
 * An address with an active invitation keeps it: its link stays valid and no second message is
 * sent, unless the first one never arrived or the organizer asked to send it again.
 * An invitation without an address is one link per trip until somebody uses it.
 */
export async function createGroupInvites(
  tripId: string,
  actorId: string,
  requestedEmails: Array<string | null>,
  options: { resend?: boolean } = {}
): Promise<{ tripName: string; invites: CreatedInvite[] }> {
  return withTransaction(async (client) => {
    const trip = await lockTrip(client, tripId);
    assertOrganizer(trip, actorId);
    assertActiveGroup(trip);
    await expirePendingInvites(client, tripId);

    const emails = [...new Set(requestedEmails.map((email) => (email == null ? null : normalizeInviteEmail(email))))];
    if (emails.length === 0) throw new GroupServiceError(400, "INVITE_REQUIRED", "Invite recipient is required");

    const results: CreatedInvite[] = [];
    let capacity = await groupCapacity(client, tripId);

    for (const email of emails) {
      if (email) {
        const member = await client.query<{ id: string }>(
          `SELECT u.id
           FROM users u
           JOIN trip_members tm ON tm.user_id = u.id AND tm.trip_id = $1
           WHERE lower(u.email) = $2`,
          [tripId, email]
        );
        if (member.rows[0]) {
          results.push({ id: "", email, status: "already_member" });
          continue;
        }
      } else {
        const link = await renewInviteLink(client, tripId, actorId);
        if (link) {
          results.push(link);
          continue;
        }
      }

      const existing = email
        ? await client.query<{ id: string; expires_at: string; delivery_failed_at: string | null }>(
            `SELECT id, expires_at, delivery_failed_at FROM trip_group_invites
             WHERE trip_id = $1 AND lower(email) = $2 AND status = 'pending'
             FOR UPDATE`,
            [tripId, email]
          )
        : { rows: [] };
      const active = existing.rows[0];

      if (active && !active.delivery_failed_at && !options.resend) {
        results.push({ id: active.id, email, status: "pending", expiresAt: active.expires_at });
        continue;
      }
      if (!active && capacity.blocked) {
        results.push({ id: "", email, status: "group_full" });
        continue;
      }
      const noticeId = email ? await reserveInviteLetter(client, actorId, email) : undefined;
      if (noticeId === null) {
        results.push({ id: active?.id ?? "", email, status: "delivery_failed", expiresAt: active?.expires_at });
        continue;
      }

      const id = existing.rows[0]?.id ?? uuid();
      const token = email ? generateInviteToken() : inviteLinkToken(id);
      const tokenHash = hashInviteToken(token);
      const expiresAt = new Date(Date.now() + INVITE_LIFETIME_MS).toISOString();

      if (existing.rows[0]) {
        await client.query(
          `UPDATE trip_group_invites
           SET token_hash = $1, expires_at = $2, created_by = $3,
               accepted_by = NULL, responded_by = NULL, accepted_at = NULL,
               responded_at = NULL, revoked_at = NULL, updated_at = now()
           WHERE id = $4`,
          [tokenHash, expiresAt, actorId, id]
        );
        await auditGroupMutation(client, {
          tripId,
          actorUserId: actorId,
          eventType: "invite.replaced",
          targetRef: id,
          details: { addressed: true },
        });
      } else {
        await client.query(
          `INSERT INTO trip_group_invites
             (id, trip_id, email, role, token_hash, status, expires_at, created_by)
           VALUES ($1, $2, $3, 'member', $4, 'pending', $5, $6)`,
          [id, tripId, email, tokenHash, expiresAt, actorId]
        );
        capacity = { ...capacity, reserved: capacity.reserved + 1, used: capacity.used + 1 };
        capacity.blocked = capacityIsBlocked(capacity.accepted, capacity.reserved);
        await auditGroupMutation(client, {
          tripId,
          actorUserId: actorId,
          eventType: "invite.created",
          targetRef: id,
          details: { addressed: Boolean(email) },
        });
      }

      results.push({ id, email, status: "pending", token, expiresAt, noticeId });
    }

    if (results.every((invite) => invite.status === "group_full")) {
      throw new GroupServiceError(409, "GROUP_FULL", "All 8 participant slots are occupied or reserved");
    }
    if (results.every((invite) => invite.status === "delivery_failed")) throw inviteLimitError();
    await client.query(
      "UPDATE trips SET workspace_mode = 'group', updated_at = now() WHERE id = $1",
      [tripId]
    );
    return { tripName: trip.name, invites: results };
  });
}

/** Remembers whether the message left, so that the next attempt repeats only the failed ones. */
export async function recordInviteDelivery(inviteId: string, token: string, delivered: boolean): Promise<void> {
  await query(
    `UPDATE trip_group_invites SET delivery_failed_at = CASE WHEN $3 THEN NULL ELSE now() END
     WHERE id = $1 AND token_hash = $2`,
    [inviteId, hashInviteToken(token), delivered]
  );
}

async function inviteTripByToken(token: string): Promise<{ trip_id: string } | undefined> {
  return queryOne<{ trip_id: string }>(
    "SELECT trip_id FROM trip_group_invites WHERE token_hash = $1",
    [hashInviteToken(token)]
  );
}

async function expireInviteByToken(token: string): Promise<void> {
  await withTransaction(async (client) => {
    const expired = await client.query<{ id: string; trip_id: string }>(
      `UPDATE trip_group_invites
       SET status = 'expired', responded_at = COALESCE(responded_at, now()), updated_at = now()
       WHERE token_hash = $1 AND status = 'pending' AND expires_at <= now()
       RETURNING id, trip_id`,
      [hashInviteToken(token)]
    );
    if (expired.rows[0]) {
      await auditGroupMutation(client, {
        tripId: expired.rows[0].trip_id,
        actorKind: "system",
        eventType: "invite.expired",
        targetRef: expired.rows[0].id,
      });
    }
  });
}

export async function inspectGroupInvite(token: string): Promise<{
  status: InviteStatus;
  addressed: boolean;
  trip: { id: string; name: string; startDate: string | null; endDate: string | null; participants: number };
}> {
  const lookup = await inviteTripByToken(token);
  if (!lookup) throw new GroupServiceError(404, "INVITE_NOT_FOUND", "Invite not found");
  return withTransaction(async (client) => {
    await expirePendingInvites(client, lookup.trip_id);
    const result = await client.query<InviteRow & LockedTrip & { participants: string }>(
      `SELECT gi.id, gi.trip_id, gi.email, gi.status, gi.expires_at, gi.accepted_by, gi.responded_by,
              t.owner_id, t.name, t.start_date::text AS start_date, t.end_date::text AS end_date,
              t.group_status, t.workspace_mode,
              (SELECT COUNT(*)::text FROM trip_members tm WHERE tm.trip_id = t.id) AS participants
       FROM trip_group_invites gi
       JOIN trips t ON t.id = gi.trip_id
       WHERE gi.token_hash = $1`,
      [hashInviteToken(token)]
    );
    const row = result.rows[0];
    if (!row) throw new GroupServiceError(404, "INVITE_NOT_FOUND", "Invite not found");
    assertGroupWorkspace(row);
    return {
      status: effectiveInviteStatus(row.status, row.expires_at),
      addressed: Boolean(row.email),
      trip: {
        id: row.trip_id,
        name: row.name,
        startDate: row.start_date,
        endDate: row.end_date,
        participants: Number(row.participants),
      },
    };
  });
}

async function lockInviteByToken(client: DbClient, token: string): Promise<InviteRow> {
  const lookup = await client.query<{ trip_id: string }>(
    "SELECT trip_id FROM trip_group_invites WHERE token_hash = $1",
    [hashInviteToken(token)]
  );
  const tripId = lookup.rows[0]?.trip_id;
  if (!tripId) throw new GroupServiceError(404, "INVITE_NOT_FOUND", "Invite not found");
  await lockTrip(client, tripId);
  const invite = await client.query<InviteRow>(
    `SELECT id, trip_id, email, status, expires_at, accepted_by, responded_by
     FROM trip_group_invites WHERE token_hash = $1 FOR UPDATE`,
    [hashInviteToken(token)]
  );
  if (!invite.rows[0]) throw new GroupServiceError(404, "INVITE_NOT_FOUND", "Invite not found");
  return invite.rows[0];
}

async function assertInviteRecipient(client: DbClient, invite: InviteRow, userId: string): Promise<void> {
  if (!invite.email) return;
  const user = await client.query<{ email: string }>("SELECT email FROM users WHERE id = $1", [userId]);
  if (!user.rows[0] || normalizeInviteEmail(user.rows[0].email) !== normalizeInviteEmail(invite.email)) {
    throw new GroupServiceError(403, "INVITE_EMAIL_MISMATCH", "Invite is addressed to another email");
  }
}

async function isTripMember(client: DbClient, tripId: string, userId: string): Promise<boolean> {
  const member = await client.query("SELECT 1 FROM trip_members WHERE trip_id = $1 AND user_id = $2", [tripId, userId]);
  return member.rows.length > 0;
}

export async function acceptGroupInvite(
  token: string,
  userId: string
): Promise<{ tripId: string; alreadyAccepted: boolean }> {
  await expireInviteByToken(token);
  return withTransaction(async (client) => {
    const invite = await lockInviteByToken(client, token);
    const trip = await lockTrip(client, invite.trip_id);
    assertGroupWorkspace(trip);
    await assertInviteRecipient(client, invite, userId);

    const isMember = await isTripMember(client, invite.trip_id, userId);
    // A link lets one person in: somebody who is in the trip already must not use it up.
    if (isMember && (!invite.email || invite.status === "accepted")) {
      return { tripId: invite.trip_id, alreadyAccepted: true };
    }
    if (invite.status === "accepted") {
      throw new GroupServiceError(409, "INVITE_ALREADY_USED", "Invite has already been used");
    }
    if (invite.status === "declined" && invite.responded_by === userId) {
      throw new GroupServiceError(409, "INVITE_DECLINED", "Invite was declined");
    }
    if (invite.status === "revoked") throw new GroupServiceError(409, "INVITE_REVOKED", "Invite was revoked");
    if (invite.status === "expired" || new Date(invite.expires_at).getTime() <= Date.now()) {
      throw new GroupServiceError(409, "INVITE_EXPIRED", "Invite has expired");
    }
    assertActiveGroup(trip);

    if (!isMember) {
      const capacity = await groupCapacity(client, invite.trip_id);
      if (capacity.accepted >= GROUP_MEMBER_LIMIT) {
        throw new GroupServiceError(409, "GROUP_FULL", "The group already has 8 accepted participants");
      }
      await client.query(
        `INSERT INTO trip_members (trip_id, user_id, role, joined_at, status)
         VALUES ($1, $2, 'member', now(), 'planning')
         ON CONFLICT (trip_id, user_id) DO NOTHING`,
        [invite.trip_id, userId]
      );
    }

    // Other invitations to the same address have nobody to wait for and would keep a place.
    const closed = await client.query<{ id: string }>(
      `UPDATE trip_group_invites
       SET status = 'accepted', accepted_by = $1, responded_by = $1,
           accepted_at = now(), responded_at = now(), updated_at = now()
       WHERE id = $2
          OR (trip_id = $3 AND status = 'pending'
              AND lower(email) = (SELECT lower(trim(email)) FROM users WHERE id = $1))
       RETURNING id`,
      [userId, invite.id, invite.trip_id]
    );
    await client.query(
      "UPDATE trips SET workspace_mode = 'group', updated_at = now() WHERE id = $1",
      [invite.trip_id]
    );
    for (const { id } of closed.rows) {
      await auditGroupMutation(client, {
        tripId: invite.trip_id,
        actorUserId: userId,
        eventType: "invite.accepted",
        targetRef: id,
      });
    }
    return { tripId: invite.trip_id, alreadyAccepted: isMember };
  });
}

export async function declineGroupInvite(
  token: string,
  userId: string
): Promise<{ tripId: string; alreadyDeclined: boolean }> {
  await expireInviteByToken(token);
  return withTransaction(async (client) => {
    const invite = await lockInviteByToken(client, token);
    await assertInviteRecipient(client, invite, userId);
    if (invite.status === "declined" && invite.responded_by === userId) {
      return { tripId: invite.trip_id, alreadyDeclined: true };
    }
    // The link still waits for the person it was made for.
    if (!invite.email && (await isTripMember(client, invite.trip_id, userId))) {
      return { tripId: invite.trip_id, alreadyDeclined: true };
    }
    if (invite.status === "accepted") throw new GroupServiceError(409, "INVITE_ALREADY_USED", "Invite was accepted");
    if (invite.status === "revoked") throw new GroupServiceError(409, "INVITE_REVOKED", "Invite was revoked");
    if (invite.status === "expired" || new Date(invite.expires_at).getTime() <= Date.now()) {
      throw new GroupServiceError(409, "INVITE_EXPIRED", "Invite has expired");
    }
    await client.query(
      `UPDATE trip_group_invites
       SET status = 'declined', responded_by = $1, responded_at = now(), updated_at = now()
       WHERE id = $2`,
      [userId, invite.id]
    );
    await auditGroupMutation(client, {
      tripId: invite.trip_id,
      actorUserId: userId,
      eventType: "invite.declined",
      targetRef: invite.id,
    });
    return { tripId: invite.trip_id, alreadyDeclined: false };
  });
}

export async function listGroupInvites(tripId: string): Promise<Array<{
  id: string;
  email: string | null;
  status: InviteStatus;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}>> {
  return withTransaction(async (client) => {
    await expirePendingInvites(client, tripId);
    const result = await client.query<{
      id: string;
      email: string | null;
      status: InviteStatus;
      expires_at: string;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT id, email, status, expires_at, created_at, updated_at
       FROM trip_group_invites WHERE trip_id = $1 ORDER BY created_at DESC`,
      [tripId]
    );
    return result.rows.map((row) => ({
      id: row.id,
      email: row.email,
      status: row.status,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  });
}

export async function revokeGroupInvite(tripId: string, inviteId: string, actorId: string): Promise<void> {
  await withTransaction(async (client) => {
    const trip = await lockTrip(client, tripId);
    assertOrganizer(trip, actorId);
    const changed = await client.query<{ id: string }>(
      `UPDATE trip_group_invites
       SET status = 'revoked', revoked_at = now(), responded_at = now(), updated_at = now()
       WHERE id = $1 AND trip_id = $2 AND status = 'pending'
       RETURNING id`,
      [inviteId, tripId]
    );
    if (!changed.rows[0]) throw new GroupServiceError(409, "INVITE_NOT_PENDING", "Invite is not pending");
    await auditGroupMutation(client, {
      tripId,
      actorUserId: actorId,
      eventType: "invite.revoked",
      targetRef: inviteId,
    });
  });
}

export async function resendGroupInvite(
  tripId: string,
  inviteId: string,
  actorId: string
): Promise<CreatedInvite> {
  return withTransaction(async (client) => {
    const trip = await lockTrip(client, tripId);
    assertOrganizer(trip, actorId);
    assertActiveGroup(trip);
    await expirePendingInvites(client, tripId);
    const current = await client.query<{ id: string; email: string | null; status: InviteStatus }>(
      "SELECT id, email, status FROM trip_group_invites WHERE id = $1 AND trip_id = $2 FOR UPDATE",
      [inviteId, tripId]
    );
    const invite = current.rows[0];
    if (!invite) throw new GroupServiceError(404, "INVITE_NOT_FOUND", "Invite not found");
    if (invite.status === "accepted") throw new GroupServiceError(409, "INVITE_ALREADY_USED", "Invite was accepted");
    if (invite.status !== "pending") {
      const capacity = await groupCapacity(client, tripId);
      if (capacity.blocked) throw new GroupServiceError(409, "GROUP_FULL", "All 8 participant slots are occupied or reserved");
    }
    const noticeId = invite.email ? await reserveInviteLetter(client, actorId, invite.email) : undefined;
    if (noticeId === null) throw inviteLimitError();
    // An unused link stays the one link of the trip; a new token would leave the shared copies dead.
    const token = !invite.email && invite.status === "pending" ? inviteLinkToken(inviteId) : generateInviteToken();
    const expiresAt = new Date(Date.now() + INVITE_LIFETIME_MS).toISOString();
    await client.query(
      `UPDATE trip_group_invites
       SET token_hash = $1, status = 'pending', expires_at = $2, created_by = $3,
           accepted_by = NULL, responded_by = NULL, accepted_at = NULL,
           responded_at = NULL, revoked_at = NULL, updated_at = now()
       WHERE id = $4`,
      [hashInviteToken(token), expiresAt, actorId, inviteId]
    );
    await auditGroupMutation(client, {
      tripId,
      actorUserId: actorId,
      eventType: "invite.resent",
      targetRef: inviteId,
    });
    return { id: inviteId, email: invite.email, status: "pending", token, expiresAt, noticeId };
  });
}

export async function setGroupStatus(
  tripId: string,
  actorId: string,
  status: GroupStatus
): Promise<GroupStatus> {
  return withTransaction(async (client) => {
    const trip = await lockTrip(client, tripId);
    assertOrganizer(trip, actorId);
    if (trip.group_status === status) return status;
    await client.query(
      `UPDATE trips
       SET group_status = $1,
           group_status_changed_at = now(),
           group_archived_at = CASE WHEN $1 = 'archived' THEN now() ELSE group_archived_at END,
           updated_at = now()
       WHERE id = $2`,
      [status, tripId]
    );
    let revokedInvites = 0;
    if (status !== "active") {
      const revoked = await client.query(
        `UPDATE trip_group_invites
         SET status = 'revoked', revoked_at = now(), responded_at = now(), updated_at = now()
         WHERE trip_id = $1 AND status = 'pending'
         RETURNING id`,
        [tripId]
      );
      revokedInvites = revoked.rowCount ?? 0;
      await revokeShareLinksOfTripInTx(client, tripId);
    }
    await auditGroupMutation(client, {
      tripId,
      actorUserId: actorId,
      eventType: `group.${status}`,
      details: { revokedInvites },
    });
    return status;
  });
}
