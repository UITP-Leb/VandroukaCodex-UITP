import assert from "node:assert/strict";
import { addressHoldsSecret, safeUrl, sanitizeAnalyticsProperties } from "../src/analytics/privacy";
import { executeHogQL } from "../src/admin/posthog-query";

const page = { origin: "https://beltripplanner.com", href: "https://beltripplanner.com/ru" };
Object.assign(globalThis, { window: { location: page } });
assert.deepEqual(sanitizeAnalyticsProperties({ step: "budget", email: "hidden", nested: { token: "hidden", count: 2 } }), { step: "budget", nested: { count: 2 } });
assert.equal(safeUrl("https://beltripplanner.com/reset?token=secret&campaign=spring"), "https://beltripplanner.com/reset?campaign=spring");

for (const address of ["/ru/reset-password?token=1", "/verify-email", "/ru/auth/callback", "/ru/join?token=1", "/ru/dashboard/friends?request=1", "/ru/dashboard/friends?invite=1", "/ru/shared-trip/1", "/ru/auth?redirect=%2Fru%2Fjoin%3Ftoken%3D1", "/ru/register?redirect=%2Fru%2Fauth%3Fredirect%3D%252Fjoin%253Ftoken%253D1"]) {
  assert.equal(addressHoldsSecret(page.origin + address), true, address);
}
for (const address of ["/", "/ru/dashboard/trips?tab=route", "/ru/events?month=5", "/ru/auth", "/ru/auth?redirect=%2Fru%2Fdashboard%2Ftrips"]) assert.equal(addressHoldsSecret(page.origin + address), false, address);
// The page a person comes from is read by the library too.
assert.deepEqual(sanitizeAnalyticsProperties({
  $referrer: `${page.origin}/ru/shared-trip/1`,
  $initial_referrer: `${page.origin}/ru/auth?redirect=%2Fru%2Fjoin%3Ftoken%3D1&utm_source=letter`,
  $session_entry_referrer: "$direct",
  $referring_domain: "beltripplanner.com",
}), {
  $referrer: `${page.origin}/ru/shared-trip`,
  $initial_referrer: `${page.origin}/ru/auth?utm_source=letter`,
  $session_entry_referrer: "$direct",
  $referring_domain: "beltripplanner.com",
});

const config = { host: "https://eu.posthog.com", projectId: "1", personalApiKey: "phx_test" };
const successFetch = async () => new Response(JSON.stringify({ results: [[7]] }), { status: 200 });
assert.deepEqual(await executeHogQL(config, "SELECT 7", successFetch as typeof fetch, 50), { results: [[7]] });

await assert.rejects(
  executeHogQL(config, "SELECT 1", (async () => new Response("error", { status: 503 })) as typeof fetch, 50),
  /PostHog 503/,
);
await assert.rejects(
  executeHogQL(config, "SELECT 1", ((_, init) => new Promise((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  })) as typeof fetch, 5),
  /Aborted/,
);
await assert.rejects(executeHogQL({ ...config, personalApiKey: "" }, "SELECT 1"), /not configured/);
console.log("analytics privacy checks passed");
