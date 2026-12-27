"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { PublicLayout } from "@/components/PublicLayout";
import { normalizeAppLocale, withLocale } from "@/i18n/locales";
import styles from "./PublicPage.module.scss";

export function PageNotFound() {
  const { t, i18n } = useTranslation();
  return (
    <PublicLayout>
      <div className={styles.page}>
        <h1 className={styles.heroTitle}>{t("publicUi.pageNotFound")}</h1>
        <Link href={withLocale("/", normalizeAppLocale(i18n.language))}>{t("join.backHome")}</Link>
      </div>
    </PublicLayout>
  );
}
