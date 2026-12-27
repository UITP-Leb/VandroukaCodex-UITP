"use client";

import { usePathname, useRouter } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Loader } from "@/components/ui";
import { useSubscriptionStore } from "@/store/subscriptionStore";
import { DEFAULT_LOCALE, getLocaleFromPath, withLocale } from "@/i18n/locales";
import styles from "./TripChatView.module.scss";

/** Shown instead of a remembered refusal, which can be from before the payment, until the server has answered. */
export function TripChatAccessCheck({ hasFailed, onRetry }: { hasFailed: boolean; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={styles.paywall}>
      {hasFailed ? (
        <>
          <p role="alert">{t("subscription.accessCheckFailed")}</p>
          <button type="button" onClick={onRetry}>{t("common.retry")}</button>
        </>
      ) : (
        <Loader />
      )}
    </div>
  );
}

/** Takes the place of the group chat for a participant whose plan does not include it. */
export function TripChatPaywall({ tripId }: { tripId: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const locale = getLocaleFromPath(usePathname()) ?? DEFAULT_LOCALE;
  const tripBilling = useSubscriptionStore((state) => state.tripAccess[tripId]);

  return (
    <div className={styles.paywall}>
      <div className={styles.paywallIcon}><LockKeyhole size={24} /></div>
      <h2>{t("subscription.upgradeRequired")}</h2>
      <p>
        {tripBilling?.billingMode === "organizer"
          ? t("subscription.groupPaymentPending")
          : t("subscription.chatPaidDesc")}
      </p>
      {tripBilling?.billingMode !== "organizer" || tripBilling?.isOrganizer ? (
        <button
          type="button"
          onClick={() => router.push(withLocale(`/dashboard/profile/billing?tripId=${encodeURIComponent(tripId)}`, locale))}
        >
          {t("subscription.goToBilling")}
        </button>
      ) : null}
    </div>
  );
}
