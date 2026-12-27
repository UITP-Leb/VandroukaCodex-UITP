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

// A real event goes through the library: cleaned of private values, but still accepted for sending.
Object.assign(process.env, {
  NODE_ENV: "production",
  NEXT_PUBLIC_POSTHOG_ENABLED: "true",
  NEXT_PUBLIC_POSTHOG_KEY: "phc_public_project_key",
  NEXT_PUBLIC_POSTHOG_HOST: "http://127.0.0.1:1",
});
const stored = new Map([["vandrouka.cookie-consent", "accepted"]]);
const localStorage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
};
const listeners = { addEventListener() {}, removeEventListener() {} };
const location = { ...page, protocol: "https:", host: "beltripplanner.com", hostname: "beltripplanner.com", pathname: "/ru", search: "", hash: "" };
const document = { ...listeners, URL: page.href, cookie: "", referrer: "", title: "", readyState: "complete", documentElement: {}, createElement: () => ({}), location };
const browser = {
  ...listeners, location, document, localStorage, sessionStorage: localStorage, screen: {}, setTimeout, clearTimeout,
  navigator: { userAgent: "Mozilla/5.0", language: "ru" }, fetch: async () => new Response("{}"),
};
Object.assign(globalThis, { window: browser, location, document, localStorage });

const { analyticsTrack, setAnalyticsOptOut, startAnalytics } = await import("../src/analytics/posthog-client");
const library = await startAnalytics();
assert.ok(library, "analytics starts with a key and a consent");
const accepted: Array<{ event: string; properties: Record<string, unknown> }> = [];
library.on("eventCaptured", (event) => accepted.push(event));
analyticsTrack("page_viewed", { pathname: "/ru", locale: "ru", email: "hidden" } as { pathname: string; locale: string });
library.capture("page_viewed", { access_token: "hidden", step: 1 });
await new Promise((resolve) => setTimeout(resolve, 50));
assert.deepEqual(accepted.map(({ event, properties }) => [event, properties.token]), [
  ["page_viewed", "phc_public_project_key"],
  ["page_viewed", "phc_public_project_key"],
]);
assert.equal(JSON.stringify(accepted).includes("hidden"), false);

// The switch in the privacy settings of the account stops the events and lets them go again.
setAnalyticsOptOut(true);
analyticsTrack("pricing_viewed", { locale: "ru" });
await new Promise((resolve) => setTimeout(resolve, 50));
assert.equal(accepted.length, 2);
setAnalyticsOptOut(false);
analyticsTrack("pricing_viewed", { locale: "ru" });
await new Promise((resolve) => setTimeout(resolve, 50));
assert.equal(accepted.length, 3);

console.log("analytics privacy checks passed");
process.exit(0);
