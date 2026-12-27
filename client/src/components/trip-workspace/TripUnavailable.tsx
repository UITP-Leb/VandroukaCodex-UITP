"use client";

import { usePathname, useRouter } from "next/navigation";
import { AlertCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, EmptyState } from "@/components/ui";
import { DEFAULT_LOCALE, getLocaleFromPath, withLocale } from "@/i18n/locales";
import shellStyles from "./TripWorkspaceShell.module.scss";

/** The opened trip cannot be shown: it is gone, closed to this person, or did not load. */
export function TripUnavailable({ reason, onRetry }: { reason: "missing" | "failed"; onRetry: () => void }) {
  const { t } = useTranslation();
  const router = useRouter();
  const locale = getLocaleFromPath(usePathname()) ?? DEFAULT_LOCALE;
  const failed = reason === "failed";

  return (
    <main className={shellStyles.page} role="alert">
      <EmptyState
        icon={<AlertCircle size={22} />}
        title={t(failed ? "tripWorkspace.unavailable.failedTitle" : "tripWorkspace.unavailable.missingTitle")}
        description={t(failed ? "tripWorkspace.unavailable.failedText" : "tripWorkspace.unavailable.missingText")}
        actions={
          <>
            {failed && <Button variant="primary" onClick={onRetry}>{t("common.retry")}</Button>}
            <Button variant={failed ? "outline" : "primary"} onClick={() => router.push(withLocale("/dashboard/trips", locale))}>
              {t("tripWorkspace.backToTrips")}
            </Button>
          </>
        }
      />
    </main>
  );
}
