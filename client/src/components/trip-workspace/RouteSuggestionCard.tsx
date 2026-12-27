"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus, Trash2, X } from "lucide-react";
import L from "leaflet";
import { useMap } from "react-leaflet";
import { useTranslation } from "react-i18next";
import { numberLocale } from "@/i18n/locales";
import { formatEventDate } from "@/landing/lib/calendar";
import { publicImageSrc } from "@/lib/catalogPhoto";
import type { RouteNearbySuggestion } from "@/lib/routeNearbySuggestions";
import { MAP_CARD_MARGIN } from "./MapPointCard";
import styles from "./RouteSuggestionCard.module.scss";

const EXIT_MS = 220;
const CARD_GAP = 8;

interface RouteSuggestionCardProps {
  suggestion: RouteNearbySuggestion;
  busy?: boolean;
  onClose: () => void;
  onAdd: (suggestion: RouteNearbySuggestion) => void;
  onDismiss: (suggestion: RouteNearbySuggestion) => void;
}

export function RouteSuggestionCard({
  suggestion,
  busy = false,
  onClose,
  onAdd,
  onDismiss,
}: RouteSuggestionCardProps) {
  const map = useMap();
  const { t, i18n } = useTranslation();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  const [visible, setVisible] = useState(false);
  const [hasImage, setHasImage] = useState(Boolean(suggestion.image));
  const [position, setPosition] = useState(() => map.latLngToContainerPoint(suggestion.coordinates));

  const updatePosition = useCallback(() => {
    setPosition(map.latLngToContainerPoint(suggestion.coordinates));
  }, [map, suggestion.coordinates]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Stable on purpose: a page that renders while the card fades out must not stop the closing.
  const requestClose = useCallback(() => {
    setVisible(false);
    if (closeTimerRef.current != null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => onCloseRef.current(), EXIT_MS);
  }, []);

  useEffect(() => {
    setHasImage(Boolean(suggestion.image));
    const frame = window.requestAnimationFrame(() => setVisible(true));
    return () => window.cancelAnimationFrame(frame);
  }, [suggestion.id, suggestion.image]);

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    // The card opens above its marker: move the map when a part of the card would be cut off.
    const point = map.latLngToContainerPoint(suggestion.coordinates);
    const left = point.x - card.offsetWidth / 2 - CARD_GAP;
    const right = point.x + card.offsetWidth / 2 + CARD_GAP - map.getSize().x;
    const top = point.y - card.offsetHeight - MAP_CARD_MARGIN;
    const offset: [number, number] = [left < 0 ? left : Math.max(0, right), Math.min(0, top)];
    if (offset[0] || offset[1]) map.panBy(offset);
  }, [map, suggestion.coordinates]);

  useEffect(() => {
    updatePosition();
    map.on("move zoom resize", updatePosition);
    map.on("click", requestClose);
    return () => {
      map.off("move zoom resize", updatePosition);
      map.off("click", requestClose);
    };
  }, [map, requestClose, updatePosition]);

  useEffect(() => {
    const node = cardRef.current;
    if (node) {
      L.DomEvent.disableClickPropagation(node);
      L.DomEvent.disableScrollPropagation(node);
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") requestClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (closeTimerRef.current != null) window.clearTimeout(closeTimerRef.current);
    };
  }, [requestClose]);

  const eventDate = suggestion.kind === "event"
    ? [
        formatEventDate(
          {
            dateLabel: suggestion.eventDateLabel,
            eventDate: suggestion.eventStartDate,
            eventEndDate: suggestion.eventEndDate,
          },
          i18n.language,
        ),
        suggestion.eventTime,
      ].filter(Boolean).join(" · ")
    : "";
  const description = [
    eventDate && t("tripWorkspace.route.nearbySuggestion.event", { date: eventDate }),
    suggestion.description?.trim(),
  ].filter(Boolean).join(" ");

  const container = map.getContainer();
  return createPortal(
    <div
      ref={cardRef}
      className={`${styles.card} ${visible ? styles.cardVisible : styles.cardHidden}`}
      style={{ left: position.x, top: position.y }}
      role="dialog"
      aria-label={suggestion.name}
      aria-live="polite"
    >
      <button
        type="button"
        className={styles.close}
        onClick={requestClose}
        aria-label={t("common.close")}
      >
        <X size={15} aria-hidden />
      </button>

      {hasImage && suggestion.image ? (
        <img
          className={styles.image}
          src={publicImageSrc(suggestion.image)}
          alt=""
          onError={() => setHasImage(false)}
        />
      ) : null}

      <div className={styles.body}>
        <div className={styles.kicker}>
          {t("tripWorkspace.route.nearbySuggestion.kicker")}
          <span aria-hidden>•</span>
          {t("tripWorkspace.route.nearbySuggestion.distance", {
            distance: new Intl.NumberFormat(numberLocale(i18n.language), { maximumFractionDigits: 1 }).format(suggestion.distanceKm),
          })}
        </div>
        <strong className={styles.title}>{suggestion.name}</strong>
        {description ? <p className={styles.description}>{description}</p> : null}
        <p className={styles.reason}>{t("tripWorkspace.route.nearbySuggestion.reason")}</p>

        <div className={styles.actions}>
          <button
            type="button"
            className={styles.add}
            disabled={busy}
            onClick={() => onAdd(suggestion)}
          >
            <Plus size={14} aria-hidden />
            {busy
              ? t("common.loading")
              : t("tripWorkspace.route.nearbySuggestion.add")}
          </button>
          <button
            type="button"
            className={styles.dismiss}
            disabled={busy}
            onClick={() => onDismiss(suggestion)}
          >
            <Trash2 size={14} aria-hidden />
            {t("tripWorkspace.route.nearbySuggestion.dismiss")}
          </button>
        </div>
      </div>
      <span className={styles.arrow} aria-hidden />
    </div>,
    container,
  );
}
