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
  generateInviteToken,
  hashInviteToken,
  inspectGroupInvite,
  recordInviteDelivery,
} = await import("../src/trips/groupService.js");
const { authorizeTrip } = await import("../src/trips/access.js");

const ids = Array.from({ length: 11 }, () => randomUUID());
const [ownerId, ...memberIds] = ids;
const tripId = randomUUID();
const legacyTripId = randomUUID();
const wizardTripId = randomUUID();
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

  console.log("group lifecycle integration passed");
} finally {
  await pool.query("DELETE FROM trips WHERE id = ANY($1::text[])", [[tripId, legacyTripId, wizardTripId]]).catch(async () => {
    await pool.query("DELETE FROM trips WHERE id IN ($1,$2,$3)", [tripId, legacyTripId, wizardTripId]);
  });
  await pool.query("DELETE FROM users WHERE id = ANY($1::text[])", [ids]).catch(async () => {
    for (const id of ids) await pool.query("DELETE FROM users WHERE id=$1", [id]);
  });
  await pool.end();
}
