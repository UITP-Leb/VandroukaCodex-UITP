import assert from "node:assert/strict";

process.env.DATABASE_URL ??= "postgresql://qa:qa@127.0.0.1:5432/vandrouka_qa_contracts";

const {
  GROUP_MEMBER_LIMIT,
  capacityIsBlocked,
  effectiveInviteStatus,
  generateInviteToken,
  hashInviteToken,
  normalizeInviteEmail,
} = await import("../src/trips/groupService.js");
const { hasTripCapability, roleCapabilities, tripPermissions } = await import("../src/trips/access.js");
const { defaultTripCreationState } = await import("../src/trips/creationState.js");
const { tripToApi } = await import("../src/trips/mapper.js");

const tokenA = generateInviteToken();
const tokenB = generateInviteToken();
assert.notEqual(tokenA, tokenB);
assert.ok(tokenA.length >= 40);
assert.equal(hashInviteToken(tokenA), hashInviteToken(tokenA));
assert.notEqual(hashInviteToken(tokenA), tokenA);
assert.equal(hashInviteToken(tokenA).length, 64);
assert.equal(normalizeInviteEmail("  USER+Trip@Example.COM "), "user+trip@example.com");

const now = Date.parse("2026-07-31T12:00:00.000Z");
assert.equal(effectiveInviteStatus("pending", "2026-07-31T12:01:00.000Z", now), "pending");
assert.equal(effectiveInviteStatus("pending", "2026-07-31T11:59:00.000Z", now), "expired");
assert.equal(effectiveInviteStatus("revoked", "2026-07-31T11:59:00.000Z", now), "revoked");

assert.equal(GROUP_MEMBER_LIMIT, 8);
assert.equal(capacityIsBlocked(7, 0), false);
assert.equal(capacityIsBlocked(7, 1), true);
assert.equal(capacityIsBlocked(8, 0), true);
assert.equal(capacityIsBlocked(9, 0), true);

const trip = {
  id: "trip",
  owner_id: "owner",
  name: "QA",
  description: "",
  note: "",
  start_date: null,
  end_date: null,
  total_budget: "0",
  currency: "BYN",
  workspace_mode: "group",
  settings_json: {},
  route_json: null,
  creation_state_json: null,
  group_status: "active" as const,
  group_status_changed_at: null,
  group_archived_at: null,
  created_at: new Date(now).toISOString(),
  updated_at: new Date(now).toISOString(),
};

assert.equal(roleCapabilities("organizer").has("group:manage"), true);
assert.equal(roleCapabilities("member").has("group:manage"), false);
assert.equal(roleCapabilities("member").has("group:leave"), true);
assert.equal(roleCapabilities("curator").has("chat:write"), true);
assert.equal(roleCapabilities("curator").has("route:read"), true);
assert.equal(roleCapabilities("curator").has("route:write"), false);
assert.equal(roleCapabilities("curator").has("calendar:write"), false);
assert.equal(roleCapabilities("curator").has("budget:write"), false);
assert.equal(hasTripCapability({ trip, role: "organizer" }, "group:manage"), true);
assert.equal(hasTripCapability({ trip, role: "member" }, "group:manage"), false);
assert.equal(hasTripCapability({ trip, role: "curator" }, "chat:write"), true);
assert.equal(hasTripCapability({ trip: { ...trip, group_status: "closed" }, role: "curator" }, "chat:write"), false);
assert.equal(hasTripCapability({ trip: { ...trip, group_status: "closed" }, role: "curator" }, "chat:read"), true);
assert.equal(hasTripCapability({ trip: { ...trip, group_status: "archived" }, role: "member" }, "group:leave"), true);

// The people invited in the wizard are visible to the organizer only; the others get their number.
const wizardAnswers = defaultTripCreationState({
  customTripGoal: "QA",
  selectedFriends: [{ id: "friend", name: "QA friend", email: "qa-friend@example.test" }],
  emailInvites: [{ id: "one", email: "qa-one@example.test" }, { id: "two", email: "qa-two@example.test" }],
});
const answersFor = (role: "organizer" | "member" | "curator") => {
  const row = { ...trip, creation_state_json: wizardAnswers };
  return tripToApi(row, tripPermissions(row, role === "organizer" ? "owner" : "somebody", role)).creationState;
};
assert.deepEqual(answersFor("organizer"), wizardAnswers);
for (const role of ["member", "curator"] as const) {
  assert.deepEqual(answersFor(role), { ...wizardAnswers, selectedFriends: [{}], emailInvites: [{}, {}] });
}

console.log("group contracts: all assertions passed");
