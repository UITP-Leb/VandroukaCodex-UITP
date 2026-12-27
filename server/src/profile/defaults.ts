import type { PublicMessageLocale } from "../lib/publicMessageCopy.js";

export const DEFAULT_PROFILE_FIELDS = {
  cover: "",
  bio: "",
  homeCity: "",
  language: "",
  timezone: "",
} as const;

export const DEFAULT_NOTIFICATIONS = {
  email: true,
  push: true,
  tripReminders: true,
  friendInvites: true,
  alesyaSuggestions: true,
} as const;

/** A choice that was never saved means "on", the state the settings show. */
export function notificationEnabled(stored: unknown, key: keyof typeof DEFAULT_NOTIFICATIONS): boolean {
  const value = stored && typeof stored === "object" ? (stored as Record<string, unknown>)[key] : undefined;
  return typeof value === "boolean" ? value : DEFAULT_NOTIFICATIONS[key];
}

export const DEFAULT_PRIVACY = {
  profileVisibility: "Friends",
  sharedTripsVisibility: "Invite-only",
  friendDiscovery: true,
  analytics: true,
} as const;

export const DEFAULT_BILLING = {
  tier: "FREE",
  paymentMethod: "",
  invoices: [],
} as const;

export const DEFAULT_SECURITY = {
  googleConnected: false,
  sessions: [
    {
      id: "session-current",
      device: "Current browser",
      location: "Unknown",
      lastSeen: "Now",
      current: true,
    },
  ],
} as const;

/** The language of the site at registration: letters and reminders use it before the profile is filled in. */
export function buildRegistrationDefaults(name: string, email: string, avatar: string, language: PublicMessageLocale | null) {
  return {
    profile_json: {
      ...DEFAULT_PROFILE_FIELDS,
      language: language ?? "",
      name,
      email,
      avatar,
    },
    notifications_json: DEFAULT_NOTIFICATIONS,
    privacy_json: DEFAULT_PRIVACY,
    billing_json: DEFAULT_BILLING,
    security_json: DEFAULT_SECURITY,
  };
}

export function mergeProfileSection<T extends Record<string, unknown>>(
  defaults: T,
  stored: Record<string, unknown> | null | undefined
): T {
  return { ...defaults, ...(stored ?? {}) } as T;
}
