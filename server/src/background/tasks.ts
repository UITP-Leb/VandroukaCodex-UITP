import { runMigrations } from "../db/migrate.js";
import { seedLocationCatalog } from "../seeds/locationCatalog.js";
import { seedNewsArticles } from "../news/seed.js";
import { ensureSerafimDevUser } from "../seeds/devUser.js";
import { ensureAiGuideUser } from "../seeds/aiGuideUser.js";
import { seedCalendarsForRoutedTrips } from "../trips/calendarFromRoute.js";
import { backfillMissingRoutesFromSelections } from "../trips/routeFromSelections.js";
import { backfillAllSharedCounts } from "../friends/sharedCount.js";
import { startTripReminderScheduler } from "../notifications/tripReminders.js";
import { indexKnowledgeBase } from "../rag/indexer.js";
import { loadStoredCurrencyRates, startCurrencyRateDownloads } from "../lib/currency.js";
import { syncMissingCatalogPhotos } from "../catalog/photos.js";

const externalTasksDisabled =
  process.env.APP_ENV === "qa" && process.env.QA_DISABLE_EXTERNAL_STARTUP_TASKS === "true";

async function runTask(label: string, task: () => Promise<void>, options?: { critical?: boolean }) {
  try {
    await task();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const prefix = options?.critical ? "failed" : "skipped";
    console.warn(`[worker] ${label} ${prefix}: ${message}`);
    if (options?.critical) throw err;
  }
}

/** Schema, reference data and repairs. Every step is idempotent. */
export async function prepareDatabase(): Promise<void> {
  await runTask("migrations", runMigrations, { critical: true });
  await runTask("stored currency rates", loadStoredCurrencyRates);
  await runTask("location catalog seed", seedLocationCatalog);
  await runTask("news seed", seedNewsArticles);
  const runtimeMode = process.env.APP_ENV || process.env.NODE_ENV || "development";
  const devSeedEnabled = runtimeMode !== "production" && process.env.ENABLE_DEV_USER_SEED === "true";
  if (externalTasksDisabled || !devSeedEnabled) {
    console.log("[worker] developer user seed disabled");
  } else {
    await runTask("dev user seed", ensureSerafimDevUser, { critical: true });
  }
  await runTask("AI guide user seed", ensureAiGuideUser);
  await runTask("trip calendar backfill", seedCalendarsForRoutedTrips);
  await runTask("missing trip route backfill", backfillMissingRoutesFromSelections);
  await runTask("friends shared_count backfill", backfillAllSharedCounts);
}

/** Tries every place without a stored photo once: an address that does not answer holds nobody up. */
export async function syncCatalogPhotos(): Promise<{ imported: number; failed: number }> {
  const total = { imported: 0, failed: 0 };
  let afterId: string | undefined;
  for (;;) {
    const portion = await syncMissingCatalogPhotos({ limit: 12, concurrency: 3, afterId });
    if (!portion.lastId) return total;
    afterId = portion.lastId;
    total.imported += portion.imported;
    total.failed += portion.failed;
  }
}

const PHOTO_SYNC_INTERVAL_MS = 6 * 60 * 60_000;

/** The next pass starts after the previous one has ended and tries the failed addresses again. */
async function keepCatalogPhotosSynced(): Promise<void> {
  await runTask("catalog photo sync", async () => void (await syncCatalogPhotos()));
  setTimeout(() => void keepCatalogPhotosSynced(), PHOTO_SYNC_INTERVAL_MS).unref();
}

const INDEX_RETRY_MS = 5 * 60_000;
const INDEX_RETRY_MAX_MS = 6 * 60 * 60_000;

/** A failure of the provider leaves texts without vectors: the index is finished later, without a restart. */
export async function completeKnowledgeIndex(retryMs = INDEX_RETRY_MS): Promise<void> {
  let complete = false;
  await runTask("knowledge index", async () => {
    complete = (await indexKnowledgeBase()).missing === 0;
  });
  if (complete) return;
  console.warn(`[worker] knowledge index is not complete, next attempt in ${Math.round(retryMs / 60_000)} min`);
  setTimeout(() => void completeKnowledgeIndex(Math.min(retryMs * 2, INDEX_RETRY_MAX_MS)), retryMs).unref();
}

/** Reminders, currency rates and photo sync run for the lifetime of the worker; indexing runs until it is complete. */
export function startBackgroundJobs(): void {
  startTripReminderScheduler();
  if (externalTasksDisabled) {
    console.log("[qa] external RAG indexing, catalog photo sync and currency download disabled");
    return;
  }
  startCurrencyRateDownloads();
  void completeKnowledgeIndex();
  void keepCatalogPhotosSynced();
}
