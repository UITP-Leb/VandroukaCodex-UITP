/** Changes the visitor makes to a saved route: order, transport, times and stops. */
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { catalogCleanName } from "@/lib/catalogLocations";
import { ensureTripOnServer } from "@/lib/ensureTripWorkspaceTrip";
import { saveOwnChoice } from "@/lib/ownPlaceChoice";
import { requireStop, saveRouteEdit } from "@/lib/routeEdits";
import {
  ORIGIN_STOP_ID,
  computeLegMetrics,
  enrichRouteLegsWithRouting,
  formatRouteDistance,
  formatRouteDuration,
} from "@/lib/routeLegRouting";
import { haversineKm } from "@/lib/routeGeo";
import { routeSaveErrorText } from "@/lib/routePointLimit";
import { showToast } from "@/lib/toast";
import { estimateTransportMetrics } from "@/lib/transportEstimator";
import { dispatchItineraryUpdated } from "@/lib/tripItineraryEvents";
import { getLegModeOptions, type RouteLeg, type RouteLegMode, type RouteStop } from "@/types/tripRoute";
import {
  ownChoiceRemoval,
  rebuildLegsForStops,
  reorderStopsIntoExistingSchedule,
  stopChronologyValue,
} from "./routeEditing";
import type { TripRouteData } from "./useTripRouteData";

export function useRouteEditing(route: TripRouteData) {
  const { t, i18n } = useTranslation();
  const {
    tripId, trip, isGuest, currentMembershipId, tripLocations, refetch, refetchLocations,
    loadedRoute, stops, setStops, legs, setLegs, displayLegs, setDisplayLegs, stopTimes, setStopTimes,
  } = route;
  const [reorderingStops, setReorderingStops] = useState(false);
  const [legPickerIndex, setLegPickerIndex] = useState<number | null>(null);
  const [updatingLegMode, setUpdatingLegMode] = useState(false);
  const [editTimeStop, setEditTimeStop] = useState<RouteStop | null>(null);
  const [draftTime, setDraftTime] = useState("");

  const preferredTransport = trip?.creationState?.transport?.preferredTransport;
  const linkStops = useCallback(async (nextStops: RouteStop[], currentLegs: RouteLeg[]) => {
    const nextLegs = rebuildLegsForStops(nextStops, currentLegs, preferredTransport);
    return {
      stops: nextStops,
      legs: await enrichRouteLegsWithRouting(nextStops, nextLegs, i18n.language).catch(() => nextLegs),
    };
  }, [i18n.language, preferredTransport]);

  const persistReorderedStops = useCallback(async (activeId: string, overId: string) => {
    if (reorderingStops) return;
    const nextStops = reorderStopsIntoExistingSchedule(stops, activeId, overId);
    if (!nextStops) return;

    const previousStops = stops;
    const previousLegs = legs;
    const rebuiltLegs = rebuildLegsForStops(nextStops, legs, preferredTransport);
    setReorderingStops(true);
    setStops(nextStops);
    setLegs(rebuiltLegs);
    setDisplayLegs(rebuiltLegs);
    setStopTimes(Object.fromEntries(nextStops.map((stop) => [stop.id, stop.time])));

    try {
      const { legs: nextLegs } = await linkStops(nextStops, legs);
      setLegs(nextLegs);
      setDisplayLegs(nextLegs);
      if (!isGuest) {
        await ensureTripOnServer(tripId);
        // Direct route write is canonical: the server rebuilds calendar in the
        // same transaction and broadcasts route/calendar update events.
        await saveRouteEdit(tripId, loadedRoute, (current) => {
          requireStop(current, activeId);
          requireStop(current, overId);
          return linkStops(
            reorderStopsIntoExistingSchedule(current.stops, activeId, overId) ?? current.stops,
            current.legs
          );
        });
        dispatchItineraryUpdated(tripId);
        await Promise.all([refetch(), refetchLocations()]);
      }
      showToast.success(t("tripWorkspace.route.orderSaved"));
    } catch (error) {
      setStops(previousStops);
      setLegs(previousLegs);
      setDisplayLegs(previousLegs);
      setStopTimes(Object.fromEntries(previousStops.map((stop) => [stop.id, stop.time])));
      showToast.error(routeSaveErrorText(error, t, "tripWorkspace.route.orderSaveError"));
      if (!isGuest) void refetch();
    } finally {
      setReorderingStops(false);
    }
  }, [
    isGuest, legs, linkStops, loadedRoute, preferredTransport, refetch, refetchLocations, reorderingStops,
    setDisplayLegs, setLegs, setStopTimes, setStops, stops, t, tripId,
  ]);

  const legPickerOptions = useMemo(() => {
    if (legPickerIndex == null || legPickerIndex < 0) return [];
    const leg = displayLegs[legPickerIndex];
    const fromStop = stops[legPickerIndex];
    const toStop = stops[legPickerIndex + 1];
    if (!leg || !fromStop || !toStop) return [];

    const from = { lat: fromStop.coordinates[0], lon: fromStop.coordinates[1] };
    const to = { lat: toStop.coordinates[0], lon: toStop.coordinates[1] };
    const directKm = haversineKm(from.lat, from.lon, to.lat, to.lon);
    return getLegModeOptions(leg, directKm).map((option) => {
      const estimate = estimateTransportMetrics(from, to, option.mode);
      if (!estimate) return option;
      return {
        ...option,
        duration: `≈${formatRouteDuration(estimate.durationMinutes * 60, i18n.language)}`,
        distance: `≈${formatRouteDistance(estimate.distanceKm * 1000, i18n.language)}`,
        via: estimate.via,
      };
    });
  }, [displayLegs, i18n.language, legPickerIndex, stops]);

  const applyLegSelection = async (mode: RouteLegMode) => {
    if (legPickerIndex == null || legPickerIndex < 0 || updatingLegMode) return;
    const index = legPickerIndex;
    const sourceLeg = legs[index];
    const fromStop = stops[index];
    const toStop = stops[index + 1];
    if (!sourceLeg || !fromStop || !toStop) return;

    setUpdatingLegMode(true);
    try {
      const metrics = await computeLegMetrics(
        { lat: fromStop.coordinates[0], lon: fromStop.coordinates[1] },
        { lat: toStop.coordinates[0], lon: toStop.coordinates[1] },
        mode,
        i18n.language
      );
      const isEdited = (item: RouteLeg) => item.fromStopId === fromStop.id && item.toStopId === toStop.id;
      const withMode = (items: RouteLeg[]) => items.map((item) =>
        isEdited(item)
          ? {
              ...item,
              mode,
              duration: metrics?.duration ?? item.duration,
              distance: metrics?.distance ?? item.distance,
              via: metrics?.via,
              segments: undefined,
            }
          : item
      );
      const nextLegs = withMode(legs);

      setLegs(nextLegs);
      setDisplayLegs(nextLegs);
      setLegPickerIndex(null);

      if (!isGuest) {
        await ensureTripOnServer(tripId);
        await saveRouteEdit(tripId, loadedRoute, (current) => {
          if (!current.legs.some(isEdited)) throw new Error("ROUTE_LEG_GONE");
          return { stops: current.stops, legs: withMode(current.legs) };
        });
        dispatchItineraryUpdated(tripId);
        await refetch();
      }
      showToast.success(t("tripWorkspace.route.transportUpdated"));
    } catch (error) {
      setLegs(legs);
      setDisplayLegs(displayLegs);
      showToast.error(routeSaveErrorText(error, t, "tripWorkspace.route.transportUpdateError"));
      if (!isGuest) void refetch();
    } finally {
      setUpdatingLegMode(false);
    }
  };

  const openEditTime = (stop: RouteStop) => {
    setEditTimeStop(stop);
    setDraftTime(stopTimes[stop.id] ?? stop.time);
  };

  const saveStopTime = async () => {
    if (!editTimeStop || !draftTime.trim()) return;
    const normalized = draftTime.trim();
    const nextTimeValue = stopChronologyValue(editTimeStop, normalized);
    if (nextTimeValue == null) {
      showToast.error(t("tripWorkspace.route.invalidTime"));
      return;
    }

    const stopIndex = stops.findIndex((stop) => stop.id === editTimeStop.id);
    const previous = stopIndex > 0 ? stops[stopIndex - 1] : null;
    const next = stopIndex >= 0 ? stops[stopIndex + 1] : null;
    const previousValue = previous ? stopChronologyValue(previous, stopTimes[previous.id] ?? previous.time) : null;
    const nextValue = next ? stopChronologyValue(next, stopTimes[next.id] ?? next.time) : null;

    if (previousValue != null && nextTimeValue <= previousValue) {
      showToast.error(t("tripWorkspace.route.timeBeforePrevious"));
      return;
    }
    if (nextValue != null && nextTimeValue >= nextValue) {
      showToast.error(t("tripWorkspace.route.timeAfterNext"));
      return;
    }

    const previousStops = stops;
    const previousTime = stopTimes[editTimeStop.id] ?? editTimeStop.time;
    const withTime = (items: RouteStop[]) => items.map((stop) =>
      stop.id === editTimeStop.id ? { ...stop, time: normalized } : stop
    );
    setStops(withTime(stops));
    setStopTimes((prev) => ({ ...prev, [editTimeStop.id]: normalized }));
    setEditTimeStop(null);

    if (isGuest) {
      showToast.success(t("tripWorkspace.route.timeSaved"));
      return;
    }

    try {
      await ensureTripOnServer(tripId);
      await saveRouteEdit(tripId, loadedRoute, (current) => {
        requireStop(current, editTimeStop.id);
        return { stops: withTime(current.stops), legs: current.legs };
      });
      dispatchItineraryUpdated(tripId);
      void refetch();
      showToast.success(t("tripWorkspace.route.timeSaved"));
    } catch (error) {
      setStops(previousStops);
      setStopTimes((prev) => ({ ...prev, [editTimeStop.id]: previousTime }));
      showToast.error(routeSaveErrorText(error, t, "tripWorkspace.route.timeSaveError"));
      void refetch();
    }
  };

  const removeStopFromRoute = async (stop: RouteStop) => {
    if (stop.type === "free-day" || stop.id === ORIGIN_STOP_ID) {
      showToast.error(t("tripWorkspace.route.removeGeneratedStopError"));
      return;
    }

    const catalog = tripLocations?.selected ?? [];
    const selected = catalog.map((selection) => selection.id);
    const explicitPlaceId = stop.placeId?.trim();
    const catalogId =
      stop.type === "attraction"
        ? ((explicitPlaceId && selected.includes(explicitPlaceId) ? explicitPlaceId : null) ??
          selected.find((id) =>
            catalog.some((c) => c.id === id && catalogCleanName(c.name, c.id) === catalogCleanName(stop.name, stop.id))
          ) ??
          null)
        : null;

    if (catalogId) {
      try {
        if (isGuest) {
          const nextStops = stops.filter((item) => item.id !== stop.id);
          setStops(nextStops);
          setLegs(rebuildLegsForStops(nextStops, legs, preferredTransport));
        } else {
          const selection = catalog.find((item) => item.id === catalogId);
          if (!selection) throw new Error("Activity selection not found");
          const removal = ownChoiceRemoval(selection, trip, currentMembershipId);
          if (!removal) {
            showToast.info(t("tripWorkspace.route.stopSelectedByAnotherParticipant"));
            return;
          }

          await ensureTripOnServer(tripId);
          await saveOwnChoice({ tripId, placeId: catalogId, membershipId: currentMembershipId, selection, trip }, false);
          dispatchItineraryUpdated(tripId);
          await refetch();
          await refetchLocations();
        }
        showToast.info(t("tripWorkspace.route.stopRemoved", { name: stop.name }));
      } catch {
        showToast.error(t("tripWorkspace.route.removeStopError"));
        if (!isGuest) void Promise.all([refetch(), refetchLocations()]);
      }
      return;
    }

    if (stop.type === "attraction" && !isGuest && !tripLocations) {
      // Without the list of chosen places nobody knows whether others have chosen this one.
      showToast.error(t("tripWorkspace.route.removeStopError"));
      void refetchLocations();
      return;
    }

    // Service/custom rows and places of old trips that nobody has chosen exist only in the
    // route. Removing them must not mutate the canonical catalog selection set; persist the
    // remaining route directly.
    const withoutStop = (items: RouteStop[]) => items.filter((item) => item.id !== stop.id);

    try {
      const next = await linkStops(withoutStop(stops), legs);
      setStops(next.stops);
      setLegs(next.legs);
      setDisplayLegs(next.legs);
      if (!isGuest) {
        await ensureTripOnServer(tripId);
        await saveRouteEdit(tripId, loadedRoute, (current) => linkStops(withoutStop(current.stops), current.legs));
        dispatchItineraryUpdated(tripId);
        await refetch();
      }
      showToast.info(t("tripWorkspace.route.stopRemoved", { name: stop.name }));
    } catch {
      setStops(stops);
      setLegs(legs);
      setDisplayLegs(displayLegs);
      showToast.error(t("tripWorkspace.route.removeStopError"));
      if (!isGuest) void refetch();
    }
  };

  return {
    reorderingStops,
    reorderStops: persistReorderedStops,
    removeStop: removeStopFromRoute,
    legPicker: {
      index: legPickerIndex,
      open: setLegPickerIndex,
      close: () => setLegPickerIndex(null),
      options: legPickerOptions,
      saving: updatingLegMode,
      select: applyLegSelection,
    },
    timeEditor: {
      stop: editTimeStop,
      open: openEditTime,
      close: () => setEditTimeStop(null),
      value: draftTime,
      setValue: setDraftTime,
      save: saveStopTime,
    },
  };
}

export type RouteEditing = ReturnType<typeof useRouteEditing>;
