/**
 * Payload SiteTexts is for public/product copy only. Admin UI copy stays in the
 * bundled i18n resources so editors cannot accidentally break the CMS itself.
 *
 * The explicit list also hides rows that were imported before this policy was
 * introduced. The prefix check prevents future adminDashboard.* keys from being
 * synced or served even when new admin labels are added later.
 */
export const INTERNAL_SITE_TEXT_KEYS = [
  "adminDashboard.title",
  "adminDashboard.subtitle",
  "adminDashboard.loading",
  "adminDashboard.loadError",
  "adminDashboard.error",
  "adminDashboard.users",
  "adminDashboard.totalUsers",
  "adminDashboard.verifiedUsers",
  "adminDashboard.percentOfAll",
  "adminDashboard.bannedUsers",
  "adminDashboard.subscriptions",
  "adminDashboard.free",
  "adminDashboard.paidMonthly",
  "adminDashboard.escortMonthly",
  "adminDashboard.monthlyRevenue",
  "adminDashboard.content",
  "adminDashboard.trips",
  "adminDashboard.flagged",
  "adminDashboard.bookings",
  "adminDashboard.pendingBookings",
  "adminDashboard.chatMessages",
  "adminDashboard.quickActions",
  "adminDashboard.manageUsers",
  "adminDashboard.tripsLink",
  "adminDashboard.bookingsLink",
  "adminDashboard.moderateChats",
  "adminDashboard.blogPosts",
  "adminDashboard.analyticsError",
  "adminDashboard.subtitleLive",
  "adminDashboard.period",
  "adminDashboard.allTime",
  "adminDashboard.platform",
  "adminDashboard.newForPeriod",
  "adminDashboard.activePlaces",
  "adminDashboard.withPhotos",
  "adminDashboard.activityTimeline",
  "adminDashboard.messages",
  "adminDashboard.catalogByCategory",
  "adminDashboard.actionQueue",
  "adminDashboard.pendingBlog",
  "adminDashboard.openEscort",
  "adminDashboard.moderatedMessages",
  "adminDashboard.placesWithoutPhotos",
  "adminDashboard.productAnalytics",
  "adminDashboard.consentedVisitors",
  "adminDashboard.retentionPending",
  "adminDashboard.noData",
  "adminDashboard.tripsByType",
  "adminDashboard.bookingsByStatus",
  "adminDashboard.d1Retention",
  "adminDashboard.d7Retention",
  "adminDashboard.d30Retention",
  "adminDashboard.trafficSources",
  "adminDashboard.catalog",
  "adminDashboard.funnel.landing_page_viewed",
  "adminDashboard.funnel.signup_completed",
  "adminDashboard.funnel.onboarding_completed",
  "adminDashboard.funnel.trip_created",
  "adminDashboard.participants",
  "adminDashboard.championships",
  "adminDashboard.events",
  "adminDashboard.opportunities",
  "adminDashboard.jury",
  "adminDashboard.faq",
  "adminDashboard.operationsSubtitle",
  "adminDashboard.unspecified",
  "adminDashboard.quickSettings",
  "adminDashboard.quickTexts",
  "adminDashboard.quickPages",
  "adminDashboard.quickPageBlocks",
  "adminDashboard.quickMedia",
  "adminDashboard.quickEvents",
  "adminDashboard.quickBlog",
  "adminDashboard.quickCatalog",
  "adminDashboard.quickNews",
  "adminDashboard.quickUsers",
  "adminDashboard.quickTrips",
  "adminDashboard.quickModeration",
  "adminDashboard.quickEscort",
  "adminDashboard.quickPartners",
] as const;

const INTERNAL_SITE_TEXT_PREFIXES = ["adminDashboard."] as const;

export function isCmsEditableSiteTextKey(key: string) {
  return !INTERNAL_SITE_TEXT_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function hiddenSiteTextKeysForAccess(): string[] {
  return [...INTERNAL_SITE_TEXT_KEYS];
}

/**
 * A row without an editor is still a copy of the bundled text of some release. It
 * follows the bundled text; the row of an editor is never replaced.
 */
export function isOutdatedBundledCopy(row: Record<string, unknown>, bundled: Record<string, string>): boolean {
  if (row.updated_by) return false;
  return Object.entries(bundled).some(([field, text]) => String(row[field] ?? "") !== text);
}

/** Names that earlier releases gave to one document. A seeded link keeps its copy of such a name. */
const RETIRED_LINK_LABELS: Record<string, Record<string, readonly string[]>> = {
  "/privacy": {
    label_be: ["Палітыка прыватнасці"],
  },
  "/terms": {
    label_ru: ["Правила пользования", "Пользовательское соглашение"],
    label_be: ["Правілы карыстання"],
    label_en: ["Terms of Use"],
    label_zh: ["服务条款"],
  },
};

/** The present names for a link that still has a name of an earlier release; the name of an editor stays. */
export function renamedLinkLabels(row: Record<string, unknown>, bundled: Record<string, string>): Record<string, string> {
  const retired = RETIRED_LINK_LABELS[String(row.href)] ?? {};
  return Object.fromEntries(
    Object.entries(bundled).filter(([field, label]) => {
      const current = String(row[field] ?? "").trim();
      return Boolean(label) && label !== current && Boolean(retired[field]?.includes(current));
    }),
  );
}

/** The note that `admin:sync-site-content` leaves on the rows it creates. */
export const BUNDLED_TEXT_DESCRIPTION = "Синхронизировано из встроенных переводов BELTRIP.";

/**
 * A copy of a text that the release no longer has. The site lays every published row
 * over the bundled texts, so a removed list item would come back from its old copy.
 */
export function isRetiredBundledCopy(row: Record<string, unknown>, bundledKeys: ReadonlySet<string>): boolean {
  if (row.updated_by || row.description !== BUNDLED_TEXT_DESCRIPTION) return false;
  return !bundledKeys.has(String(row.key));
}
