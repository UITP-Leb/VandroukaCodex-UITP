"use client";

import type { AnalyticsEventMap, AnalyticsEventName, AnalyticsUserProperties } from "./events";
import { addressHoldsSecret, sanitizeAnalyticsProperties } from "./privacy";

type Client = typeof import("posthog-js").default;
let client: Client | null = null;
let initializing: Promise<Client | null> | null = null;
const CONSENT_KEY = "vandrouka.cookie-consent";
let optedOut = false;

/** The choice from the privacy settings of the signed-in account; it adds to the cookie consent of the browser. */
export function setAnalyticsOptOut(value: boolean) { optedOut = value; }

export function analyticsConfigured() {
  return process.env.NODE_ENV === "production" && process.env.NEXT_PUBLIC_POSTHOG_ENABLED === "true" && Boolean(process.env.NEXT_PUBLIC_POSTHOG_KEY);
}
function enabled() {
  return analyticsConfigured() && typeof window !== "undefined" && localStorage.getItem(CONSENT_KEY) === "accepted" &&
    !optedOut && !addressHoldsSecret(window.location.href);
}
export async function startAnalytics(): Promise<Client | null> {
  if (!enabled()) return null;
  if (client) return client;
  if (initializing) return initializing;
  initializing = import("posthog-js").then(({ default: posthog }) => {
    // The page or the choice may have changed while the library was loading.
    if (!enabled()) { initializing = null; return null; }
    posthog.init(process.env.NEXT_PUBLIC_POSTHOG_KEY!, {
      api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com",
      capture_pageview: false, capture_pageleave: false, autocapture: false, rageclick: false,
      // Feature flags are not used, and their request is not covered by before_send.
      advanced_disable_flags: true,
      disable_session_recording: true, mask_all_text: true, mask_all_element_attributes: true,
      mask_personal_data_properties: true, custom_personal_data_properties: ["email", "phone", "name"],
      property_denylist: ["$current_url", "$initial_current_url", "$session_entry_url"],
      before_send: (event) => {
        if (!event) return null;
        // `token` is the public project key that the library adds itself; it drops an event without it.
        const { token } = event.properties;
        event.properties = { ...sanitizeAnalyticsProperties(event.properties as Record<string, unknown>), token };
        if (event.$set) event.$set = sanitizeAnalyticsProperties(event.$set);
        if (event.$set_once) event.$set_once = sanitizeAnalyticsProperties(event.$set_once);
        return event;
      },
    });
    client = posthog;
    return client;
  }).catch(() => null);
  return initializing;
}
export function analyticsTrack<Name extends AnalyticsEventName>(name: Name, properties: AnalyticsEventMap[Name]) { void startAnalytics().then((posthog) => posthog?.capture(name, sanitizeAnalyticsProperties(properties))); }
export function analyticsIdentify(id: string, properties: AnalyticsUserProperties) { void startAnalytics().then((posthog) => posthog?.identify(id, sanitizeAnalyticsProperties(properties))); }
export function analyticsReset() { client?.reset(); }
