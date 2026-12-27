"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "motion/react";
import { Banknote, Calendar, Clock, MapPin, Star, X } from "lucide-react";
import {
  catalogDescription,
  catalogDisplayName,
  fetchCatalogLocationsByIds,
} from "@/lib/catalogLocations";
import { catalogLocalizedMeta } from "@/lib/catalogLocalization";
import { resolveCatalogImageSrc } from "@/lib/catalogPhoto";
import { departureCity, departureLabel } from "@/lib/departureLabel";
import { resolveDepartureCoordinates } from "@/lib/routeLegRouting";
import { useAccessibleOverlay, useOverlayClick } from "@/hooks/useAccessibleOverlay";
import type { CatalogLocation } from "@/types/tripLocationsCatalog";
import type { DepartureLocation } from "./onboardingTypes";
import { Button } from "@/components/ui/Button";
import styles from "./RoutePlaceModal.module.scss";

interface RoutePlaceModalProps {
  placeId: string | null;
  initialPlace?: CatalogLocation | null;
  departure: DepartureLocation;
  isInRoute: boolean;
  onAddToRoute: (placeId: string) => void;
  onRemoveFromRoute: (placeId: string) => void;
  onClose: () => void;
}

function haversineKm(a: [number, number], b: [number, number]): number {
  const R = 6371;
  const dLat = ((b[0] - a[0]) * Math.PI) / 180;
  const dLon = ((b[1] - a[1]) * Math.PI) / 180;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h =
    sinLat * sinLat +
    Math.cos((a[0] * Math.PI) / 180) *
      Math.cos((b[0] * Math.PI) / 180) *
      sinLon *
      sinLon;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function RoutePlaceModal({
  placeId,
  initialPlace = null,
  departure,
  isInRoute,
  onAddToRoute,
  onRemoveFromRoute,
  onClose,
}: RoutePlaceModalProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [place, setPlace] = useState<CatalogLocation | null>(initialPlace);

  useEffect(() => {
    if (!placeId) {
      setPlace(null);
      return;
    }

    if (initialPlace?.id === placeId) {
      setPlace(initialPlace);
    }

    let cancelled = false;
    void fetchCatalogLocationsByIds([placeId]).then((items) => {
      if (!cancelled) setPlace(items[0] ?? initialPlace ?? null);
    });

    return () => {
      cancelled = true;
    };
  }, [initialPlace, placeId]);

  const modalRef = useRef<HTMLDivElement>(null);
  useAccessibleOverlay({ open: true, containerRef: modalRef, onClose });
  const overlayClick = useOverlayClick(onClose);

  const name = useMemo(
    () => (place ? catalogDisplayName(place, lang) : ""),
    [place, lang],
  );

  const imageSrc = place ? resolveCatalogImageSrc(place) : "";
  const description = place ? catalogDescription(place, lang) : "";
  const city = place ? catalogLocalizedMeta(place, "city", lang) : "";
  const duration = place ? catalogLocalizedMeta(place, "duration", lang) : "";
  const bestSeason = place ? catalogLocalizedMeta(place, "bestSeason", lang) : "";
  const distanceKm = useMemo(() => {
    const start = resolveDepartureCoordinates(departure);
    // No distance from a start that was not found on the map.
    return place && start ? Math.round(haversineKm(start, place.coordinates)) : 0;
  }, [departure, place]);

  const fee =
    place?.entryFee != null
      ? `${place.entryFee} BYN`
      : place?.price != null
        ? `${place.price} BYN`
        : t("onboarding.notSpecified");

  const dist =
    place && distanceKm > 0
      ? t("onboarding.distanceFromDeparture", {
          km: distanceKm,
          city: departureCity(departure, t) || departureLabel(departure, t),
        })
      : null;

  const alesyaInsight = useMemo(() => {
    if (!place) return "";
    const key = place.sourceCategory || place.category;
    const insights: Record<string, string> = {
      castle: t("onboarding.insightCastle", { name }),
      palace: t("onboarding.insightPalace", { name }),
      church: t("onboarding.insightChurch", { name }),
      nature: t("onboarding.insightNature", { name }),
      museum: t("onboarding.insightMuseum", { name }),
      fortress: t("onboarding.insightFortress", { name }),
      industrial: t("onboarding.insightIndustrial", { name }),
      estate: t("onboarding.insightEstate", { name }),
      culture: t("onboarding.insightMuseum", { name }),
      food: t("onboarding.insightDefault", { name }),
      entertainment: t("onboarding.insightDefault", { name }),
    };
    return insights[key] ?? t("onboarding.insightDefault", { name });
  }, [name, place, t]);

  const handleAdd = useCallback(() => {
    if (!placeId) return;
    onAddToRoute(placeId);
    onClose();
  }, [placeId, onAddToRoute, onClose]);

  const handleRemove = useCallback(() => {
    if (!placeId) return;
    onRemoveFromRoute(placeId);
    onClose();
  }, [placeId, onRemoveFromRoute, onClose]);

  return (
    <AnimatePresence>
      <motion.div
        className={styles.overlay}
        {...overlayClick}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
      >
        <motion.div
          ref={modalRef}
          className={styles.modal}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="onboarding-place-title"
          onClick={(event) => event.stopPropagation()}
          initial={{ opacity: 0, y: 18, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 18, scale: 0.96 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        >
          <button
            type="button"
            className={styles.closeBtn}
            onClick={onClose}
            aria-label={t("onboarding.close")}
          >
            <X size={20} />
          </button>

          {place ? (
            <>
              <div className={styles.imageWrap}>
                {imageSrc ? (
                  <img
                    src={imageSrc}
                    alt={name}
                    className={styles.placeImage}
                    loading="lazy"
                    onError={(event) => {
                      (event.target as HTMLImageElement).style.display = "none";
                    }}
                  />
                ) : (
                  <div className={styles.imageFallback}>
                    <MapPin size={34} />
                  </div>
                )}
              </div>

              <div className={styles.detailsCol}>
                <h2 id="onboarding-place-title" className={styles.placeTitle}>
                  {name}
                </h2>

                <div className={styles.metaRow}>
                  {city && (
                    <span className={styles.metaItem}>
                      <MapPin size={13} />
                      {city}
                    </span>
                  )}
                  {typeof place.rating === "number" && Number.isFinite(place.rating) && (
                    <span className={styles.metaItem}>
                      <Star size={13} />
                      {place.rating.toFixed(1)}
                    </span>
                  )}
                  {duration && (
                    <span className={styles.metaItem}>
                      <Clock size={13} />
                      {duration}
                    </span>
                  )}
                </div>

                {description && (
                  <p className={styles.placeDescription}>{description}</p>
                )}

                <div className={styles.statsGrid}>
                  <div className={styles.statItem}>
                    <Clock size={15} />
                    <span className={styles.statLabel}>{t("onboarding.duration")}</span>
                    <span className={styles.statValue}>
                      {duration || t("onboarding.notSpecified")}
                    </span>
                  </div>
                  <div className={styles.statItem}>
                    <Banknote size={15} />
                    <span className={styles.statLabel}>{t("onboarding.price")}</span>
                    <span className={styles.statValue}>{fee}</span>
                  </div>
                  {bestSeason && (
                    <div className={styles.statItem}>
                      <Calendar size={15} />
                      <span className={styles.statLabel}>
                        {t("onboarding.bestSeason")}
                      </span>
                      <span className={styles.statValue}>{bestSeason}</span>
                    </div>
                  )}
                  {dist && (
                    <div className={styles.statItem}>
                      <MapPin size={15} />
                      <span className={styles.statLabel}>{t("onboarding.distance")}</span>
                      <span className={styles.statValue}>{dist}</span>
                    </div>
                  )}
                </div>

                {alesyaInsight && (
                  <div className={styles.insightCard}>
                    <div className={styles.insightAvatar}>A</div>
                    <div className={styles.insightContent}>
                      <span className={styles.insightLabel}>
                        {t("onboarding.alesyaInsight")}
                      </span>
                      <p className={styles.insightText}>{alesyaInsight}</p>
                    </div>
                  </div>
                )}

                <div className={styles.modalActions}>
                  <Button variant="secondary" size="md" onClick={onClose}>
                    {t("onboarding.cancel")}
                  </Button>
                  {isInRoute ? (
                    <Button variant="primary" size="md" onClick={handleRemove}>
                      {t("onboarding.removeFromRoute")}
                    </Button>
                  ) : (
                    <Button variant="primary" size="md" onClick={handleAdd}>
                      {t("onboarding.addToRoute")}
                    </Button>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className={styles.loadingBody}>
              <div className={styles.loadingImage} />
              <div className={styles.loadingLines}>
                <span />
                <span />
                <span />
              </div>
            </div>
          )}
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
