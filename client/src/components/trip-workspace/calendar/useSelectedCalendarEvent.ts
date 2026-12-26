"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  deleteTripBooking,
  deleteTripCalendarEvent,
  saveTripCalendarEvents,
  syncTripRouteFromCalendar,
} from "@/hooks/useTripWorkspaceSections";
import { ensureTripOnServer } from "@/lib/ensureTripWorkspaceTrip";
import { saveOwnChoice } from "@/lib/ownPlaceChoice";
import { saveRouteEdit } from "@/lib/routeEdits";
import { showToast } from "@/lib/toast";
import { dispatchItineraryUpdated } from "@/lib/tripItineraryEvents";
import type { CalendarEvent } from "@/types/tripCalendar";
import { ownChoiceRemoval } from "../route/routeEditing";
import {
  calendarChanges,
  calendarSaveErrorKey,
  formatTimeMinutes,
  parseTimeFromLine,
  rebuildRouteLegs,
  routeStopIdFromEvent,
  sortEventsChronologically,
  withCalendarEventTime,
} from "./calendarModel";
import type { TripCalendarData } from "./useTripCalendarData";

/** The event opened from the grid: changing its time and deleting it. */
export function useSelectedCalendarEvent({
  tripId,
  isGuest,
  calendar,
}: {
  tripId: string;
  isGuest: boolean;
  calendar: TripCalendarData;
}) {
  const { t } = useTranslation();
  const {
    currentMembershipId,
    days,
    loadedRoute,
    locationsLoaded,
    preferredTransport,
    refetch,
    refetchLocations,
    refetchRoute,
    resetDays,
    routeStops,
    selectedLocations,
    setDays,
    trip,
  } = calendar;
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [selectedEventTime, setSelectedEventTime] = useState("10:00");
  const [savingSelectedEvent, setSavingSelectedEvent] = useState(false);

  const handleOpenEvent = (event: CalendarEvent) => {
    setSelectedEvent(event);
    const parsedTime = parseTimeFromLine(event.time ?? event.lines[0]?.fallback);
    setSelectedEventTime(parsedTime == null ? "10:00" : formatTimeMinutes(parsedTime));
  };

  const handleSaveSelectedEventTime = async () => {
    if (!selectedEvent || savingSelectedEvent) return;
    const currentEvent = days.flatMap((day) => day.events).find((event) => event.id === selectedEvent.id);
    if (!currentEvent || currentEvent.date !== selectedEvent.date || currentEvent.time !== selectedEvent.time) {
      // Another member has moved or deleted the event while its window was open.
      showToast.error(t("tripWorkspace.calendar.staleError"));
      setSelectedEvent(null);
      return;
    }
    const previousSelectedEvent = selectedEvent;
    const updatedEvent = withCalendarEventTime(currentEvent, selectedEventTime);
    const previousDays = days;
    const nextDays = days.map((day) =>
      day.date === updatedEvent.date
        ? {
            ...day,
            events: sortEventsChronologically(
              day.events.map((event) => (event.id === updatedEvent.id ? updatedEvent : event)),
            ),
          }
        : day,
    );

    setDays(nextDays);
    setSelectedEvent(updatedEvent);

    if (isGuest) {
      showToast.success(t("tripWorkspace.calendar.timeUpdated"));
      return;
    }

    setSavingSelectedEvent(true);
    try {
      await ensureTripOnServer(tripId);
      const { events, order } = calendarChanges(previousDays, nextDays, updatedEvent.id);
      if (events.length > 0) await saveTripCalendarEvents(tripId, events, order);
      await syncTripRouteFromCalendar(tripId);
      await Promise.all([refetch(), refetchRoute()]);
      dispatchItineraryUpdated(tripId);
      showToast.success(t("tripWorkspace.calendar.timeUpdated"));
    } catch (error) {
      const errorKey = calendarSaveErrorKey(error);
      resetDays();
      // The window of an outdated event is closed: opened again, it shows the current time.
      setSelectedEvent(errorKey === "tripWorkspace.calendar.staleError" ? null : previousSelectedEvent);
      showToast.error(t(errorKey));
      void Promise.all([refetch(), refetchRoute()]);
    } finally {
      setSavingSelectedEvent(false);
    }
  };

  const handleDeleteEvent = async (event: CalendarEvent) => {
    const routeStopId = routeStopIdFromEvent(event, tripId);
    const routeStop = routeStopId ? routeStops.find((stop) => stop.id === routeStopId) : undefined;
    const catalogId = routeStop?.placeId ?? routeStop?.place_id;
    if (!isGuest && !event.bookingId && routeStopId && (!loadedRoute || (catalogId && !locationsLoaded))) {
      // Until both have loaded nobody knows whether others have chosen this place.
      showToast.error(t("tripWorkspace.calendar.deleteEventError"));
      void Promise.all([refetchRoute(), refetchLocations()]);
      return;
    }
    const selection =
      catalogId && !event.bookingId ? selectedLocations.find((item) => item.id === catalogId) : undefined;
    // The same rule as on the route page: a member gives up only their own choice.
    const removal = selection ? ownChoiceRemoval(selection, trip, currentMembershipId) : null;
    const ownChoice = { tripId, placeId: catalogId ?? "", membershipId: currentMembershipId, selection, trip };
    if (selection && !removal) {
      showToast.info(t("tripWorkspace.route.stopSelectedByAnotherParticipant"));
      return;
    }
    if (selection && removal && removal.remaining.length > 0) {
      // Others still go there, so the event stays in the calendar.
      try {
        await ensureTripOnServer(tripId);
        await saveOwnChoice(ownChoice, false);
        await Promise.all([refetch(), refetchRoute(), refetchLocations()]);
        dispatchItineraryUpdated(tripId);
        showToast.info(t("tripWorkspace.locations.removedMyChoice", { name: event.titleFallback }));
      } catch {
        showToast.error(t("tripWorkspace.calendar.deleteEventError"));
        void Promise.all([refetch(), refetchRoute(), refetchLocations()]);
      }
      return;
    }

    setDays((current) =>
      current.map((day) => {
        const events = day.events.filter((item) => item.id !== event.id);
        return {
          ...day,
          events,
          emptyState: events.length === 0 ? (day.emptyState ?? "add") : undefined,
        };
      }),
    );
    setSelectedEvent((current) => (current?.id === event.id ? null : current));

    if (isGuest) {
      showToast.success(t("tripWorkspace.calendar.eventDeleted"));
      return;
    }

    try {
      await ensureTripOnServer(tripId);
      if (event.bookingId) {
        await deleteTripBooking(tripId, event.bookingId);
      } else if (selection) {
        await saveOwnChoice(ownChoice, false);
      } else if (routeStop) {
        await saveRouteEdit(tripId, loadedRoute, (current) => {
          const nextStops = current.stops.filter((stop) => stop.id !== routeStop.id);
          return {
            stops: nextStops.map((stop, index) => ({ ...stop, showStart: index === 0 })),
            legs: rebuildRouteLegs(nextStops, current.legs, preferredTransport),
          };
        });
      } else {
        await deleteTripCalendarEvent(tripId, event.id);
      }

      await Promise.all([refetch(), refetchRoute(), refetchLocations()]);
      dispatchItineraryUpdated(tripId);
      showToast.success(t("tripWorkspace.calendar.eventDeleted"));
    } catch {
      resetDays();
      showToast.error(t("tripWorkspace.calendar.deleteEventError"));
      void Promise.all([refetch(), refetchRoute(), refetchLocations()]);
    }
  };

  return {
    handleDeleteEvent,
    handleOpenEvent,
    handleSaveSelectedEventTime,
    savingSelectedEvent,
    selectedEvent,
    selectedEventTime,
    setSelectedEvent,
    setSelectedEventTime,
  };
}

export type SelectedCalendarEvent = ReturnType<typeof useSelectedCalendarEvent>;
