"use client";

import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { emitTripSync } from "@/lib/tripSyncBus";
import { PageTransition } from "@/components/PageTransition";
import { TripWorkspaceShell } from "@/components/trip-workspace/TripWorkspaceShell";
import { TripUnavailable } from "@/components/trip-workspace/TripUnavailable";
import { tripSectionHref } from "@/components/trip-workspace/tripWorkspaceNavConfig";
import { Loader } from "@/components/ui";
import { DEFAULT_LOCALE, getLocaleFromPath, stripLocaleFromPath, withLocale } from "@/i18n/locales";
import { activateWorkspaceTrip } from "@/lib/ensureTripWorkspaceTrip";
import { useFinishListedDraft } from "@/hooks/useFinishListedDraft";
import { useTripCreationState } from "@/hooks/useTripCreationState";
import { useTripItinerarySync } from "@/hooks/useTripItinerarySync";
import { useTripRealtime } from "@/hooks/useTripRealtime";
import { useTripSync } from "@/hooks/useTripSync";
import { prefetchTripWorkspaceSections } from "@/lib/tripQueryKeys";
import { ApiError } from "@/lib/apiClient";
import { useTripsStore } from "@/store/tripsStore";
import { useAuthStore } from "@/store/authStore";
import { useSubscriptionStore } from "@/store/subscriptionStore";
import { getFeatureAccess } from "@/types/subscription";

/** The pause before a lost redirect is asked for again. */
const REDIRECT_REPEAT_MS = 1500;

export function TripWorkspaceLayoutClient({
  tripId,
  children,
}: {
  tripId: string;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const { isGuest, isAuthenticated, isHydrated } = useAuthStore();

  const router = useRouter();
  const pathname = usePathname();
  const trip = useTripsStore((s) => s.trips.find((tr) => tr.id === tripId));
  const hasTrip = Boolean(trip);
  const [unavailable, setUnavailable] = useState<"missing" | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);

  // The sections wait for the trip itself: a link may lead to a deleted or a closed one.
  const openTripId = hasTrip ? tripId : "";
  useTripCreationState(openTripId);
  useFinishListedDraft(openTripId);
  useTripItinerarySync(openTripId);
  useTripSync(openTripId);
  useTripRealtime(openTripId);

  useLayoutEffect(() => {
    activateWorkspaceTrip(tripId);
  }, [tripId, isGuest]);

  useEffect(() => {
    if (!isHydrated || isGuest || !isAuthenticated) return;
    let left = false;
    setUnavailable(null);
    void useTripsStore.getState().syncTrip(tripId).then((result) => {
      if (left || result === "synced" || useTripsStore.getState().getTripById(tripId)) return;
      setUnavailable(result);
    });
    return () => {
      left = true;
    };
  }, [tripId, isHydrated, isGuest, isAuthenticated, attempt]);

  // A later refresh may find the trip gone. After deleting it here nothing is active any more:
  // the page is already on the way to the list and needs no message.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (hasTrip) wasOpenRef.current = true;
    else if (wasOpenRef.current && useTripsStore.getState().activeTrip === tripId) setUnavailable("missing");
  }, [hasTrip, tripId]);

  // The chat is the first section and belongs to the paid plan. Without it a person who enters the
  // trip starts on the route; the chat tab still explains the plan.
  const isEnteringRef = useRef(true);
  const redirectRepeatRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    // The repeat is for a person who only waits: a click may already have asked for another page.
    const cancelRepeat = () => window.clearTimeout(redirectRepeatRef.current);
    window.addEventListener("click", cancelRepeat, true);
    return () => {
      window.removeEventListener("click", cancelRepeat, true);
      cancelRepeat();
    };
  }, [pathname]);
  useEffect(() => {
    if (!hasTrip || !isEnteringRef.current || !isHydrated || isGuest || !isAuthenticated) return;
    isEnteringRef.current = false;
    const opensChat = () => {
      const path = stripLocaleFromPath(window.location.pathname).replace(/\/$/, "");
      return path === tripSectionHref(tripId) && !window.location.search;
    };
    if (!opensChat()) return;
    void useSubscriptionStore.getState().loadTripAccess(tripId).then((access) => {
      if (getFeatureAccess(access.tier).canAccessGroupChat || !opensChat()) return;
      const locale = getLocaleFromPath(window.location.pathname) ?? DEFAULT_LOCALE;
      const openRoute = () => router.replace(withLocale(tripSectionHref(tripId, "route"), locale));
      openRoute();
      // Next.js sometimes drops a redirect that meets its own prefetch of the page, and the payment screen would stay.
      redirectRepeatRef.current = window.setTimeout(openRoute, REDIRECT_REPEAT_MS);
    }).catch(() => undefined);
  }, [hasTrip, isAuthenticated, isGuest, isHydrated, router, tripId]);

  // Emit trip:dates-changed when the date range mutates so calendar/budget refresh.
  const lastDatesRef = useRef<{ start?: string; end?: string }>({});
  useEffect(() => {
    const start = trip?.startDate;
    const end = trip?.endDate;
    const prev = lastDatesRef.current;
    if (prev.start === start && prev.end === end) return;
    const hadPrevious = prev.start !== undefined || prev.end !== undefined;
    lastDatesRef.current = { start, end };
    if (hadPrevious) {
      emitTripSync({
        type: "trip:dates-changed",
        tripId,
        startDate: start,
        endDate: end,
      });
    }
  }, [tripId, trip?.startDate, trip?.endDate]);

  useEffect(() => {
    if (!isHydrated || isGuest || !isAuthenticated) return;
    void prefetchTripWorkspaceSections(queryClient, tripId).catch((error) => {
      if (error instanceof ApiError && error.status === 401) return;
      console.warn("[trip workspace] prefetch failed:", error);
    });
  }, [tripId, isHydrated, isGuest, isAuthenticated, queryClient]);

  if (!hasTrip) {
    if (!unavailable) return <Loader fullPage />;
    return <TripUnavailable reason={unavailable} onRetry={() => setAttempt((value) => value + 1)} />;
  }

  return (
    <PageTransition fullscreen>
      <TripWorkspaceShell tripId={tripId}>
        {children}
      </TripWorkspaceShell>
    </PageTransition>
  );
}
