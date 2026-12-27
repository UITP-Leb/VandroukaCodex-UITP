"use client";

import { usePathname, useRouter } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSubscriptionStore } from "@/store/subscriptionStore";
import { DEFAULT_LOCALE, getLocaleFromPath, withLocale } from "@/i18n/locales";
import styles from "./TripChatView.module.scss";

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
