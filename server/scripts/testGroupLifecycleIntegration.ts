import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const parsedUrl = new URL(databaseUrl);
const databaseName = parsedUrl.pathname.replace(/^\//, "").toLowerCase();
if (!new Set(["localhost", "127.0.0.1", "::1"]).has(parsedUrl.hostname) || !/(qa|test)/.test(databaseName)) {
  throw new Error("Refusing group lifecycle integration test outside a local QA/test database");
}

const { pool } = await import("../src/db/pool.js");
const {
  GroupServiceError,
  acceptGroupInvite,
  createGroupInvites,
  currentGroupCapacity,
  declineGroupInvite,
  generateInviteToken,
  hashInviteToken,
  inspectGroupInvite,
  recordInviteDelivery,
  resendGroupInvite,
} = await import("../src/trips/groupService.js");
const { authorizeTrip } = await import("../src/trips/access.js");
const { tripInvites } = await import("../src/trips/mapper.js");
const { createTripReadonlyShareLink, loadReadonlyTripShare } = await import("../src/trips/shareService.js");

const ids = Array.from({ length: 11 }, () => randomUUID());
const [ownerId, ...memberIds] = ids;
const tripId = randomUUID();
const legacyTripId = randomUUID();
const wizardTripId = randomUUID();
const linkTripId = randomUUID();
const curatorId = memberIds[9]!;

try {
  const migration = await pool.query("SELECT to_regclass('trip_group_invites') AS table_name");
  assert(migration.rows[0]?.table_name, "migration 031 is not applied");

  for (const [index, userId] of ids.entries()) {
    await pool.query(
      `INSERT INTO users (id, email, password_hash, name, is_verified)
       VALUES ($1,$2,'qa-not-a-login-hash',$3,true)`,
      [userId, `qa-release-group-${userId}@example.test`, `QA group user ${index}`]
    );
  }

  await pool.query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status)
     VALUES ($1,$2,'qa-release-group-concurrency','', 'group', 'active')`,
    [tripId, ownerId]
  );
  for (const [index, userId] of [ownerId, ...memberIds.slice(0, 6)].entries()) {
    await pool.query(
      `INSERT INTO trip_members (trip_id, user_id, role, status)
       VALUES ($1,$2,$3,'ready')`,
      [tripId, userId, index === 0 ? "organizer" : "member"]
    );
  }

  const tokenA = generateInviteToken();
  const tokenB = generateInviteToken();
  await pool.query(
    `INSERT INTO trip_group_invites
       (id, trip_id, token_hash, status, expires_at, created_by)
     VALUES ($1,$3,$4,'pending',now()+interval '1 day',$5),
            ($2,$3,$6,'pending',now()+interval '1 day',$5)`,
    [randomUUID(), randomUUID(), tripId, hashInviteToken(tokenA), ownerId, hashInviteToken(tokenB)]
  );

  const concurrent = await Promise.allSettled([
    acceptGroupInvite(tokenA, memberIds[6]!),
    acceptGroupInvite(tokenB, memberIds[7]!),
  ]);
  const accepted = concurrent.filter((result) => result.status === "fulfilled");
  const rejected = concurrent.filter((result) => result.status === "rejected");
  assert.equal(accepted.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0]?.status === "rejected" && rejected[0].reason instanceof GroupServiceError);
  assert.equal(rejected[0]?.status === "rejected" ? rejected[0].reason.code : "", "GROUP_FULL");
  const finalCount = await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM trip_members WHERE trip_id=$1",
    [tripId]
  );
  assert.equal(Number(finalCount.rows[0]?.count), 8);

  await pool.query(
    `INSERT INTO trip_curator_assignments
       (id, trip_id, user_id, assigned_by, status, starts_at)
     VALUES ($1,$2,$3,'qa-admin','active',now())`,
    [randomUUID(), tripId, curatorId]
  );
  assert.equal((await authorizeTrip(tripId, curatorId, "route:read")).ok, true);
  assert.equal((await authorizeTrip(tripId, curatorId, "route:write")).ok, false);
  await pool.query(
    "UPDATE trip_curator_assignments SET status='revoked', revoked_at=now() WHERE trip_id=$1 AND user_id=$2",
    [tripId, curatorId]
  );
  assert.equal((await authorizeTrip(tripId, curatorId, "route:read")).ok, false);

  await pool.query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status)
     VALUES ($1,$2,'qa-release-group-legacy-over-eight','', 'group', 'active')`,
    [legacyTripId, ownerId]
  );
  for (const [index, userId] of [ownerId, ...memberIds.slice(0, 8)].entries()) {
    await pool.query(
      `INSERT INTO trip_members (trip_id, user_id, role, status)
       VALUES ($1,$2,$3,'ready')`,
      [legacyTripId, userId, index === 0 ? "organizer" : "member"]
    );
  }
  await assert.rejects(
    createGroupInvites(legacyTripId, ownerId, [null]),
    (error: unknown) => error instanceof GroupServiceError && error.code === "GROUP_FULL"
  );
  const preserved = await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM trip_members WHERE trip_id=$1",
    [legacyTripId]
  );
  assert.equal(Number(preserved.rows[0]?.count), 9);

  // Inviting the same people again keeps the links they already received.
  await pool.query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status)
     VALUES ($1,$2,'qa-release-group-wizard','', 'group', 'active')`,
    [wizardTripId, ownerId]
  );
  await pool.query(
    "INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1,$2,'organizer','ready')",
    [wizardTripId, ownerId]
  );
  const address = (index: number) => `qa-release-invitee-${index}-${wizardTripId}@example.test`;
  const invite = async (emails: string[], options?: { resend?: boolean }) =>
    (await createGroupInvites(wizardTripId, ownerId, emails, options)).invites;
  const [arrived, failed] = await invite([address(1), address(2)]);
  assert.ok(arrived?.token && failed?.token);
  await recordInviteDelivery(arrived.id, arrived.token, true);
  await recordInviteDelivery(failed.id, failed.token, false);

  const [arrivedAgain, failedAgain] = await invite([address(1).toUpperCase(), address(2)]);
  assert.deepEqual([arrivedAgain?.id, arrivedAgain?.status, arrivedAgain?.token], [arrived.id, "pending", undefined]);
  assert.equal(failedAgain?.id, failed.id);
  assert.ok(failedAgain?.token && failedAgain.token !== failed.token, "an undelivered invitation is sent again");
  await recordInviteDelivery(failedAgain.id, failedAgain.token, true);
  assert.equal((await inspectGroupInvite(arrived.token)).status, "pending", "the first link still works");
  const [resent] = await invite([address(1)], { resend: true });
  assert.ok(resent?.token, "an explicit repeat sends a new link");

  // Seven places are left next to the organizer: the people who fit are invited, the rest is reported.
  const crowd = await invite([1, 2, 3, 4, 5, 6, 7, 8].map(address));
  assert.deepEqual(crowd.map((item) => item.status), [...Array<string>(7).fill("pending"), "group_full"]);
  assert.equal(crowd.filter((item) => item.token).length, 5);
  await assert.rejects(
    invite([address(8)]),
    (error: unknown) => error instanceof GroupServiceError && error.code === "GROUP_FULL"
  );

  // The link of a trip: one place, given out again until somebody uses it.
  await pool.query(
    `INSERT INTO trips (id, owner_id, name, description, workspace_mode, group_status, start_date, end_date)
     VALUES ($1,$2,'qa-release-group-link','', 'group', 'active', '2027-02-10', '2027-02-14')`,
    [linkTripId, ownerId]
  );
  await pool.query(
    "INSERT INTO trip_members (trip_id, user_id, role, status) VALUES ($1,$2,'organizer','ready')",
    [linkTripId, ownerId]
  );
  const inviteLink = async () => {
    const link = (await createGroupInvites(linkTripId, ownerId, [null])).invites[0];
    assert.ok(link?.token);
    return { id: link.id, token: link.token, expiresAt: link.expiresAt! };
  };
  const reserved = async () => (await currentGroupCapacity(linkTripId)).reserved;
  const statusOf = async (id: string) => (await tripInvites(linkTripId)).find((item) => item.id === id)?.status;
  const refusal = (code: string) => (error: unknown) => error instanceof GroupServiceError && error.code === code;

  // Issued before the link could be repeated: its token is known only to whoever received it.
  await pool.query(
    `INSERT INTO trip_group_invites (id, trip_id, token_hash, status, expires_at, created_by)
     VALUES ($1,$2,$3,'pending',now()+interval '1 day',$4)`,
    [randomUUID(), linkTripId, hashInviteToken(generateInviteToken()), ownerId]
  );
  const link = await inviteLink();
  await pool.query("UPDATE trip_group_invites SET expires_at = now() + interval '1 hour' WHERE id = $1", [link.id]);
  const repeated = await Promise.all(Array.from({ length: 8 }, inviteLink));
  for (const again of repeated) assert.deepEqual([again.id, again.token], [link.id, link.token]);
  assert.equal(await reserved(), 2, "a repeated link takes no further place");
  assert.ok(Date.parse(repeated[0]!.expiresAt) > Date.now() + 6 * 24 * 60 * 60 * 1000, "it is valid for its full time again");

  assert.equal((await resendGroupInvite(linkTripId, link.id, ownerId)).token, link.token, "sending it again keeps the shared copies alive");
  assert.deepEqual([(await inviteLink()).id, await reserved()], [link.id, 2]);

  const preview = await inspectGroupInvite(link.token);
  assert.deepEqual([preview.trip.startDate, preview.trip.endDate], ["2027-02-10", "2027-02-14"]);
  const share = await createTripReadonlyShareLink(linkTripId, ownerId);
  const shared = await loadReadonlyTripShare(share.url.split("/").at(-1)!);
  assert.deepEqual([shared?.trip.startDate, shared?.trip.endDate], ["2027-02-10", "2027-02-14"]);

  // Somebody who is in the trip already leaves the link to the person it was made for.
  assert.deepEqual(await acceptGroupInvite(link.token, ownerId), { tripId: linkTripId, alreadyAccepted: true });
  assert.equal((await declineGroupInvite(link.token, ownerId)).tripId, linkTripId);
  assert.equal(await statusOf(link.id), "pending");

  // Whoever joins by the link closes the invitation to their own address as well.
  const friend = memberIds[0]!;
  const [addressed] = (await createGroupInvites(linkTripId, ownerId, [`QA-release-group-${friend}@example.test`])).invites;
  assert.ok(addressed?.token);
  assert.equal(await reserved(), 3);
  assert.deepEqual(await acceptGroupInvite(link.token, friend), { tripId: linkTripId, alreadyAccepted: false });
  assert.equal(await statusOf(addressed.id), "accepted");
  assert.equal(await reserved(), 1);
  assert.deepEqual(await acceptGroupInvite(link.token, friend), { tripId: linkTripId, alreadyAccepted: true });
  assert.deepEqual(await acceptGroupInvite(addressed.token, friend), { tripId: linkTripId, alreadyAccepted: true });
  await assert.rejects(acceptGroupInvite(link.token, memberIds[1]!), refusal("INVITE_ALREADY_USED"));

  const next = await inviteLink();
  assert.notEqual(next.id, link.id);
  assert.notEqual(next.token, link.token, "a used link is replaced by a new one");
  await pool.query("DELETE FROM trip_members WHERE trip_id = $1 AND user_id = $2", [linkTripId, friend]);
  await assert.rejects(acceptGroupInvite(link.token, friend), refusal("INVITE_ALREADY_USED"));

  // The time of an invitation ends by itself, also for a page that only reads the trip.
  await pool.query("UPDATE trip_group_invites SET expires_at = now() - interval '1 minute' WHERE id = $1", [next.id]);
  assert.equal(await statusOf(next.id), "expired");
  assert.equal(await reserved(), 1);

  console.log("group lifecycle integration passed");
} finally {
  await pool.query("DELETE FROM trips WHERE id = ANY($1::text[])", [[tripId, legacyTripId, wizardTripId, linkTripId]]).catch(async () => {
    await pool.query("DELETE FROM trips WHERE id IN ($1,$2,$3,$4)", [tripId, legacyTripId, wizardTripId, linkTripId]);
  });
  await pool.query("DELETE FROM users WHERE id = ANY($1::text[])", [ids]).catch(async () => {
    for (const id of ids) await pool.query("DELETE FROM users WHERE id=$1", [id]);
  });
  await pool.end();
}
