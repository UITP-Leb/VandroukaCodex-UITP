"use client";

import {
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { saveTripCalendarEvents, syncTripRouteFromCalendar } from "@/hooks/useTripWorkspaceSections";
import { ensureTripOnServer } from "@/lib/ensureTripWorkspaceTrip";
import { showToast } from "@/lib/toast";
import { dispatchItineraryUpdated } from "@/lib/tripItineraryEvents";
import type { CalendarDay } from "@/types/tripCalendar";
import {
  applyDragEnd,
  calendarChanges,
  calendarSaveErrorKey,
  findEventDay,
  isMovableCalendarEvent,
  moveEventBetweenDays,
} from "./calendarModel";
import type { TripCalendarData } from "./useTripCalendarData";

/** Prefer the column under the cursor — closestCorners misses empty days beside tall cards. */
export const calendarCollisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args);
  if (pointerCollisions.length > 0) return pointerCollisions;
  return rectIntersection(args);
};

async function persistCalendarMove(tripId: string, before: CalendarDay[], after: CalendarDay[], eventId: string) {
  await ensureTripOnServer(tripId);
  const { events, order } = calendarChanges(before, after, eventId);
  if (events.length > 0) await saveTripCalendarEvents(tripId, events, order);
  await syncTripRouteFromCalendar(tripId);
  dispatchItineraryUpdated(tripId);
}

/** Moving event cards inside a day and between days. */
export function useCalendarDrag({
  tripId,
  isGuest,
  calendar,
}: {
  tripId: string;
  isGuest: boolean;
  calendar: TripCalendarData;
}) {
  const { t } = useTranslation();
  const { days, loadedCalendar, refetch, refetchLocations, refetchRoute, resetDays, setDays } = calendar;
  const [activeId, setActiveId] = useState<string | null>(null);
  const dragSnapshotRef = useRef<{
    days: CalendarDay[];
    loadedCalendar: TripCalendarData["loadedCalendar"];
    date: string;
    position: number;
  } | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const handleDragStart = ({ active }: DragStartEvent) => {
    const activeEventId = String(active.id);
    const date = findEventDay(days, activeEventId);
    if (!date) return;
    const day = days.find((d) => d.date === date);
    const event = day?.events.find((item) => item.id === activeEventId);
    if (!event || !isMovableCalendarEvent(event)) return;
    setActiveId(activeEventId);
    const position = day?.events.findIndex((e) => e.id === activeEventId) ?? 0;
    dragSnapshotRef.current = { days, loadedCalendar, date, position };
  };

  /** Escape, a rotated phone or a drop outside the calendar: the card returns to its day. */
  const handleDragCancel = () => {
    const snapshot = dragSnapshotRef.current;
    dragSnapshotRef.current = null;
    setActiveId(null);
    if (!snapshot) return;
    // Another member's change may have arrived during the drag: it must stay on the screen.
    if (snapshot.loadedCalendar === loadedCalendar) setDays(snapshot.days);
    else resetDays();
  };

  const handleDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    const overId = String(over.id);
    const activeEventId = String(active.id);
    const activeDate = findEventDay(days, activeEventId);
    const activeEvent = days.find((day) => day.date === activeDate)?.events.find((event) => event.id === activeEventId);
    if (!activeEvent || !isMovableCalendarEvent(activeEvent)) return;

    setDays((prev) => {
      const dayDates = prev.map((d) => d.date);
      const sourceDate = findEventDay(prev, activeEventId);
      const destDate = dayDates.includes(overId) ? overId : findEventDay(prev, overId);
      if (!sourceDate || !destDate || sourceDate === destDate) return prev;
      return moveEventBetweenDays(prev, activeEventId, sourceDate, destDate);
    });
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over) {
      handleDragCancel();
      return;
    }
    const activeEventId = String(active.id);
    const snapshot = dragSnapshotRef.current;
    dragSnapshotRef.current = null;
    setActiveId(null);
    if (!snapshot) return;

    const overId = String(over.id);
    const { next, changed } = applyDragEnd(days, activeEventId, overId, snapshot.date);
    const finalDays = changed ? next : days;
    const finalDate = findEventDay(finalDays, activeEventId);
    const finalDay = finalDays.find((day) => day.date === finalDate);
    const finalPosition = finalDay?.events.findIndex((event) => event.id === activeEventId) ?? -1;
    const didMove = Boolean(
      finalDate && finalPosition >= 0 && (snapshot.date !== finalDate || snapshot.position !== finalPosition),
    );

    setDays(finalDays);
    if (!didMove || !finalDate) return;

    if (!isGuest) {
      void persistCalendarMove(tripId, snapshot.days, finalDays, activeEventId)
        .then(async () => {
          // Calendar is allowed to reverse-sync the canonical route. Refresh
          // both views immediately so a card drag changes route order, legs
          // and map numbering without waiting for another navigation/reload.
          await Promise.all([refetch(), refetchRoute(), refetchLocations()]);
          showToast.success(t("tripWorkspace.calendar.eventMoved"));
        })
        .catch((error) => {
          resetDays();
          showToast.error(t(calendarSaveErrorKey(error)));
          void Promise.all([refetch(), refetchRoute(), refetchLocations()]);
        });
    } else {
      showToast.info(t("tripWorkspace.calendar.guestDragHint"));
    }
  };

  const activeEvent = activeId ? (days.flatMap((d) => d.events).find((e) => e.id === activeId) ?? null) : null;

  return { activeEvent, activeId, handleDragCancel, handleDragEnd, handleDragOver, handleDragStart, sensors };
}
