"use client";

import { DndContext, DragOverlay, type UniqueIdentifier } from "@dnd-kit/core";
import { format, parseISO } from "date-fns";
import { be, enUS, ru, zhCN } from "date-fns/locale";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { motion } from "motion/react";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { TripCalendarSkeleton } from "@/components/trip-workspace/TripPageSkeletons";
import { Button, EmptyState } from "@/components/ui";
import { useAuthGate } from "@/hooks/useAuthGate";
import { DEFAULT_LOCALE, getLocaleFromPath, withLocale } from "@/i18n/locales";
import { datePattern, normalizeAppLocale } from "@/lib/dateUtils";
import { dragAccessibility } from "@/lib/dragAccessibility";
import { showToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/authStore";
import { CalendarDayColumn } from "./calendar/CalendarDayColumn";
import { CalendarEventDialog, CreateCalendarEventDialog } from "./calendar/CalendarDialogs";
import { EventCardContent, eventTypeClassName } from "./calendar/CalendarEventCard";
import {
  belarusToday,
  isRouteCalendarEvent,
  routeStopIdFromEvent,
  tripWeekOffset,
} from "./calendar/calendarModel";
import { calendarCollisionDetection, useCalendarDrag } from "./calendar/useCalendarDrag";
import { useCreateCalendarEvent } from "./calendar/useCreateCalendarEvent";
import { useSelectedCalendarEvent } from "./calendar/useSelectedCalendarEvent";
import { useTripCalendarData } from "./calendar/useTripCalendarData";
import styles from "./TripCalendarView.module.scss";

interface TripCalendarViewProps {
  tripId: string;
}

const DATE_LOCALES = { ru, en: enUS, be, zh: zhCN } as const;

export function TripCalendarView({ tripId }: TripCalendarViewProps) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const pathname = usePathname();
  const locale = getLocaleFromPath(pathname) ?? DEFAULT_LOCALE;
  const dateLocale = DATE_LOCALES[normalizeAppLocale(i18n.language)];
  const { isGuest } = useAuthStore();
  const { ensureAuth, gate } = useAuthGate(t("tripWorkspace.calendar.guestCreateHint"));

  const [weekOffset, setWeekOffset] = useState(0);
  const [direction, setDirection] = useState(0);
  const calendar = useTripCalendarData(tripId, isGuest, weekOffset);
  const { baseWeekStart, days, hasLoaded, isLoading, selectedDate, setSelectedDate, tripEndDate, weekEnd, weekStart } =
    calendar;
  const createForm = useCreateCalendarEvent({ tripId, isGuest, ensureAuth, calendar });
  const selection = useSelectedCalendarEvent({ tripId, isGuest, calendar });
  const { activeEvent, activeId, handleDragCancel, handleDragEnd, handleDragOver, handleDragStart, sensors } =
    useCalendarDrag({ tripId, isGuest, calendar });

  const monthLabel = format(weekStart, datePattern("LLLL yyyy", i18n.language), { locale: dateLocale });

  const href = useCallback(
    (section: string, query?: string) =>
      withLocale(`/dashboard/trip/${tripId}/${section}${query ? `?${query}` : ""}`, locale),
    [locale, tripId],
  );

  // On a phone an edge swipe moves between weeks as well.
  const weekSwipeRef = useRef<{ x: number; y: number; atStart: boolean; atEnd: boolean } | null>(null);

  const gridRef = useRef<HTMLDivElement>(null);
  const showTodayRef = useRef(false);

  /** Brings today's column into view on narrow screens, once its week is on screen. */
  const showToday = useCallback(() => {
    const today = belarusToday();
    const grid = gridRef.current;
    if (!showTodayRef.current || isLoading || !days.some((day) => day.date === today)) return;
    const column = grid?.querySelector(`[data-date="${today}"]`);
    if (!grid || !column) return;
    showTodayRef.current = false;
    grid.scrollLeft += column.getBoundingClientRect().left - grid.getBoundingClientRect().left;
  }, [days, isLoading]);
  useEffect(showToday, [showToday]);

  const handleToday = () => {
    const today = belarusToday();
    showTodayRef.current = true;
    setDirection(0);
    setWeekOffset(tripWeekOffset(baseWeekStart, tripEndDate, today));
    showToday();
  };

  const canGoPrev = weekOffset > 0;
  const canGoNext = !tripEndDate || weekEnd < tripEndDate;

  const handlePrev = () => {
    if (!canGoPrev) return;
    setDirection(-1);
    setWeekOffset((v) => v - 1);
  };

  const handleNext = () => {
    if (!canGoNext) return;
    setDirection(1);
    setWeekOffset((v) => v + 1);
  };

  const handleAlesya = () => {
    router.push(href("assistant"));
  };

  const handleEventAction = () => {
    const { selectedEvent } = selection;
    if (!selectedEvent) return;
    if (selectedEvent.type === "flight") {
      router.push(href("route"));
      selection.setSelectedEvent(null);
      return;
    }
    if (
      selectedEvent.type === "activity" ||
      selectedEvent.type === "walk" ||
      selectedEvent.type === "route-stop" ||
      selectedEvent.type === "restaurant" ||
      selectedEvent.type === "fuel" ||
      isRouteCalendarEvent(selectedEvent)
    ) {
      const stopId = routeStopIdFromEvent(selectedEvent, tripId);
      router.push(href("route", stopId ? `focusStop=${encodeURIComponent(stopId)}` : undefined));
      selection.setSelectedEvent(null);
      return;
    }
    showToast.info(t("tripWorkspace.calendar.hotelDetailsSoon"));
  };

  /** The target of a move is another event or, on a free day, the day itself. */
  const dragTargetName = (id: UniqueIdentifier) => {
    const event = days.flatMap((day) => day.events).find((item) => item.id === id);
    if (event) return t(event.titleKey, event.titleFallback);
    const day = days.find((item) => item.date === id);
    return day ? format(parseISO(day.date), datePattern("EEEE, d MMMM", i18n.language), { locale: dateLocale }) : "";
  };

  if (isLoading && !hasLoaded) {
    return <TripCalendarSkeleton />;
  }

  if (calendar.loadFailed) {
    return (
      <div className={styles.root} data-trip-id={tripId}>
        <EmptyState
          title={t("tripWorkspace.calendar.loadError")}
          actions={
            <Button size="sm" variant="outline" onClick={() => void calendar.refetch()}>
              {t("common.retry")}
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className={styles.root} data-trip-id={tripId} data-dragging={activeId ? "" : undefined}>
      <header className={styles.header}>
        <motion.h1
          key={monthLabel}
          className={styles.monthTitle}
          initial={{ opacity: 0, y: direction * 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22 }}
        >
          {monthLabel}
        </motion.h1>
        <div className={styles.headerActions} data-alesya-target="calendar-nav">
          <motion.button
            type="button"
            className={styles.navBtn}
            onClick={handlePrev}
            disabled={!canGoPrev}
            aria-label={t("common.previous")}
            whileHover={{ scale: 1.04 }}
            whileTap={{ scale: 0.96 }}
          >
            <ChevronLeft size={18} />
          </motion.button>
          <Button size="sm" variant="outline" onClick={handleToday}>
            {t("tripWorkspace.calendar.today")}
          </Button>
          <motion.button
            type="button"
            className={styles.navBtn}
            onClick={handleNext}
            disabled={!canGoNext}
            aria-label={t("common.next")}
            whileHover={{ scale: 1.04 }}
            whileTap={{ scale: 0.96 }}
          >
            <ChevronRight size={18} />
          </motion.button>
        </div>
      </header>

      <DndContext
        sensors={sensors}
        collisionDetection={calendarCollisionDetection}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
        accessibility={dragAccessibility(t, dragTargetName)}
      >
        <div
          key={weekOffset}
          ref={gridRef}
          className={styles.weekGrid}
          onTouchStart={(event) => {
            if (!window.matchMedia("(max-width: 480px)").matches || activeId) return;
            const touch = event.touches[0];
            const grid = event.currentTarget;
            if (!touch) return;
            weekSwipeRef.current = {
              x: touch.clientX,
              y: touch.clientY,
              atStart: grid.scrollLeft <= 5,
              atEnd: grid.scrollLeft + grid.clientWidth >= grid.scrollWidth - 5,
            };
          }}
          onTouchEnd={(event) => {
            const start = weekSwipeRef.current;
            weekSwipeRef.current = null;
            const touch = event.changedTouches[0];
            if (!touch || !start || activeId) return;
            const dx = touch.clientX - start.x;
            const dy = touch.clientY - start.y;
            if (Math.abs(dx) < 85 || Math.abs(dx) <= Math.abs(dy) * 1.4) return;
            if (dx < 0 && start.atEnd) handleNext();
            else if (dx > 0 && start.atStart) handlePrev();
          }}
          role="region"
          aria-label={monthLabel}
          tabIndex={0}
          data-alesya-target="calendar-grid"
          style={{ "--calendar-columns": Math.max(1, days.length) } as CSSProperties}
        >
          {days.map((day) => (
            <CalendarDayColumn
              key={day.date}
              day={day}
              selectedDate={selectedDate}
              dateLocale={dateLocale}
              isDragging={activeId !== null}
              onSelectDay={setSelectedDate}
              onAdd={createForm.handleAdd}
              onOpenEvent={selection.handleOpenEvent}
              onDeleteEvent={(event) => void selection.handleDeleteEvent(event)}
              onAlesya={handleAlesya}
            />
          ))}
        </div>

        <DragOverlay dropAnimation={{ duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }}>
          {activeEvent ? (
            <article className={cn(styles.eventCard, styles.eventCardOverlay, eventTypeClassName(activeEvent.type))}>
              <EventCardContent event={activeEvent} />
            </article>
          ) : null}
        </DragOverlay>
      </DndContext>

      <CalendarEventDialog selection={selection} dateLocale={dateLocale} onOpenRoute={handleEventAction} />
      <CreateCalendarEventDialog
        form={createForm}
        dateLocale={dateLocale}
        routePickerCoordinates={calendar.routePickerCoordinates}
      />

      {gate}
    </div>
  );
}
