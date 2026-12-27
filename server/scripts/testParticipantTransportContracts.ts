import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://contract:contract@127.0.0.1:1/contract";

const policy = await import("../src/trips/participantTransport.js");

assert.equal(policy.canMutateParticipantPlan("member", "u1", "u1"), true);
assert.equal(policy.canMutateParticipantPlan("member", "u1", "u2"), false);
assert.equal(policy.canMutateParticipantPlan("organizer", "u1", "u2"), true);
assert.equal(policy.canMutateParticipantPlan("curator", "u1", "u1"), false);

const used = new Set<string>();
const styles = Array.from({ length: 8 }, (_, index) => {
  const key = policy.chooseParticipantColorKey(`membership-${index}`, used);
  used.add(key);
  return policy.participantLineStyle(key);
});
assert.equal(used.size, 8, "1..8 participants must receive distinct stable colors");
assert.equal(new Set(styles.map((style) => `${style.dashArray ?? "solid"}:${style.weight}:${style.label}`)).size, 8);

const belarusPlace = {
  label: "Минск",
  city: "Минск",
  country: "Беларусь",
  countryCode: "BY",
  coordinates: [53.9, 27.56] as [number, number],
  source: "route-stop" as const,
  sourceId: "minsk",
  verifiedAt: new Date().toISOString(),
};
const foreignPlace = { ...belarusPlace, label: "Варшава", country: "Польша", countryCode: "PL", coordinates: [52.23, 21.01] as [number, number] };
assert.equal(policy.isDomesticBelarusFlight(belarusPlace, { ...belarusPlace, coordinates: [52.1, 23.7] }), true);
assert.equal(policy.isDomesticBelarusFlight(foreignPlace, belarusPlace), false);
assert.equal(policy.participantPlanEvidenceStatus(["ready", "ready"], true), "confirmed");
assert.equal(policy.participantPlanEvidenceStatus(["ready", "ready"], false), "draft");
assert.equal(policy.participantPlanEvidenceStatus(["ready", "unavailable"], true), "unavailable");
assert.equal(policy.participantPlanStatusAt({ status: "confirmed", providerExpiresAt: "2020-01-01T00:00:00.000Z" }), "stale");
assert.equal(policy.normalizeTransportCurrency("rub"), "RUB");
assert.equal(policy.normalizeTransportCurrency("invalid"), "BYN");

console.log("participant transport contracts: roles, colors, domestic flights and plan freshness passed");
