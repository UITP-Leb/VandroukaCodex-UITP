"use client";

import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { BedDouble, GripVertical, Plane, UtensilsCrossed, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { SafeImage } from "@/components/ui";
import { publicImageSrc } from "@/lib/catalogPhoto";
import { cn } from "@/lib/utils";
import type { CalendarEvent } from "@/types/tripCalendar";
import { isMovableCalendarEvent } from "./calendarModel";
import styles from "../TripCalendarView.module.scss";

export function eventTypeClassName(type: CalendarEvent["type"]): string {
  if (type === "flight") return styles.eventFlight;
  if (type === "hotel") return styles.eventHotel;
  return styles.eventActivity;
}

/** With `onOpen` the title is a button, so that the keyboard reaches what a click on the card does. */
export function EventCardContent({ event, onOpen }: { event: CalendarEvent; onOpen?: () => void }) {
  const { t } = useTranslation();
  const title = t(event.titleKey, event.titleFallback);
  const isRestaurant =
    event.tagKey.includes("restaurant") ||
    event.tagKey.includes("lunch") ||
    event.tagKey.includes("dinner") ||
    event.tagKey.includes("breakfast");
  const TypeIcon =
    event.type === "flight" ? Plane : event.type === "hotel" ? BedDouble : isRestaurant ? UtensilsCrossed : null;

  return (
    <>
      {event.image && (
        <div className={styles.eventImageWrap}>
          <SafeImage
            src={publicImageSrc(event.image)}
            alt={title}
            fill
            className={styles.eventImage}
          />
        </div>
      )}

      <div className={styles.eventBody}>
        <div className={styles.eventTagRow}>
          <span className={styles.eventTag}>{t(event.tagKey, event.tagFallback)}</span>
          {TypeIcon && <TypeIcon size={14} aria-hidden className={styles.eventTypeIcon} />}
        </div>
        <h3 className={styles.eventTitle}>
          {onOpen ? (
            <button
              type="button"
              className={styles.eventTitleButton}
              onClick={(clickEvent) => {
                clickEvent.stopPropagation();
                onOpen();
              }}
            >
              {title}
            </button>
          ) : (
            title
          )}
        </h3>
        {event.lines.map((line) => (
          <p key={line.key} className={styles.eventLine}>
            {t(line.key, line.fallback)}
          </p>
        ))}
      </div>
    </>
  );
}

export function SortableEventCard({
  event,
  onOpen,
  onDelete,
  isDragOverlay,
  disabled,
}: {
  event: CalendarEvent;
  onOpen: (event: CalendarEvent) => void;
  onDelete: (event: CalendarEvent) => void;
  isDragOverlay?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging } = useSortable({
    id: event.id,
    disabled,
  });
  const didDragRef = useRef(false);

  useEffect(() => {
    if (isDragging) {
      didDragRef.current = true;
      return;
    }
    // The browser may send a click right after the drop, or none at all: only an immediate one is ignored.
    const timer = window.setTimeout(() => {
      didDragRef.current = false;
    }, 100);
    return () => window.clearTimeout(timer);
  }, [isDragging]);

  const style = {
    transform: transform ? CSS.Transform.toString(transform) : undefined,
    transition: isDragging ? transition : undefined,
  };

  const handleClick = () => {
    if (didDragRef.current) {
      didDragRef.current = false;
      return;
    }
    onOpen(event);
  };

  return (
    <div ref={setNodeRef} style={style} className={styles.eventCardWrap}>
      <article
        className={cn(
          styles.eventCard,
          eventTypeClassName(event.type),
          disabled && styles.eventCardStatic,
          isDragging && styles.eventCardDragging,
          isDragOverlay && styles.eventCardOverlay,
        )}
        onClick={handleClick}
      >
        {!isDragOverlay && (
          <button
            type="button"
            className={styles.eventDelete}
            aria-label={t("tripWorkspace.calendar.deleteEvent")}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(clickEvent) => {
              clickEvent.stopPropagation();
              onDelete(event);
            }}
          >
            <X size={14} aria-hidden />
          </button>
        )}
        {!disabled && (
          <button
            // After a move with the keyboard the focus returns here, not to the delete button.
            ref={setActivatorNodeRef}
            type="button"
            className={styles.eventDragHandle}
            {...attributes}
            {...listeners}
            aria-label={t("tripWorkspace.calendar.dragToReorder")}
            onClick={(e) => e.stopPropagation()}
          >
            <GripVertical size={17} aria-hidden />
          </button>
        )}
        <EventCardContent event={event} onOpen={handleClick} />
      </article>
    </div>
  );
}
