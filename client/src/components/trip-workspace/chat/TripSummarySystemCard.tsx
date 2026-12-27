"use client";

import {
  CalendarDays,
  MapPin,
  Route,
  Target,
  Train,
  Wallet,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useTripBudget, useTripRoute } from "@/hooks/useTripWorkspaceSections";
import { loadPlaceNames } from "@/lib/placeDirectory";
import { knownTripStops } from "@/lib/tripPlan";
import { buildTripSummaryCardModel, shownStopIds, type CurrentTripPlan } from "@/lib/tripSummarySystemMessage";
import { useAuthStore } from "@/store/authStore";
import type { Trip } from "@/store/tripsStore";
import type { RouteStop } from "@/types/tripRoute";
import styles from "./TripSummarySystemCard.module.scss";

interface TripSummarySystemCardProps {
  trip: Trip;
  onPrompt?: (prompt: string) => void;
}

const ROW_ICONS: Record<string, ReactNode> = {
  departure: <MapPin size={15} aria-hidden />,
  route: <Route size={15} aria-hidden />,
  dates: <CalendarDays size={15} aria-hidden />,
  transport: <Train size={15} aria-hidden />,
  goal: <Target size={15} aria-hidden />,
  budget: <Wallet size={15} aria-hidden />,
};

export function TripSummarySystemCard({ trip }: TripSummarySystemCardProps) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "tripWorkspace.chat.tripSummary" });
  const { t: tRoot } = useTranslation();
  // The route and the budget change on their own pages, the trip in the store keeps older copies.
  const isGuest = useAuthStore((state) => state.isGuest);
  const { data: route } = useTripRoute(isGuest ? "" : trip.id);
  const { data: budget } = useTripBudget(isGuest ? "" : trip.id);
  const current: CurrentTripPlan = {
    stops: route ? (route.stops as RouteStop[]).map((stop) => ({ id: stop.placeId, name: stop.name })) : undefined,
    budget: budget ? { amount: Number(budget.total_budget ?? 0), currency: String(budget.currency ?? "BYN") } : undefined,
  };
  const stopIds = shownStopIds(current.stops ?? knownTripStops(trip)).join(",");
  const [, setNamedStops] = useState("");
  useEffect(() => {
    if (!stopIds) return;
    let cancelled = false;
    loadPlaceNames(stopIds.split(","))
      .then(() => { if (!cancelled) setNamedStops(stopIds); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [stopIds]);
  const model = buildTripSummaryCardModel(trip, t, tRoot, i18n.language, current);

  return (
    <div className={styles.content} aria-label={model.title}>
      <header className={styles.header}>
        <h3 className={styles.title}>{model.title}</h3>
        <p className={styles.subtitle}>{model.subtitle}</p>
      </header>

      <section className={styles.section}>
        <p className={styles.sectionLabel}>{t("overview")}</p>
        <ul className={styles.rows}>
          {model.rows.map((row) => (
            <li key={row.id} className={styles.row}>
              <span className={styles.rowIcon}>{ROW_ICONS[row.id] ?? <MapPin size={15} />}</span>
              <div className={styles.rowBody}>
                <span className={styles.rowLabel}>{row.label}</span>
                <span className={styles.rowValue}>{row.value}</span>
                {row.hint ? <span className={styles.rowHint}>{row.hint}</span> : null}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.alesyaSection}>
        <p className={styles.sectionLabel}>{model.alesyaTitle}</p>
        <p className={styles.alesyaHint}>{model.alesyaHint}</p>
      </section>
    </div>
  );
}
