"use client";

import { useMemo } from "react";
import type { Trip } from "@/store/tripsStore";

/** Sum and currency of the trip estimate. The estimate of a route is always in BYN. */
export function tripEstimate(trip: Trip): { total: number; currency: string } {
  const routeTotal = trip.route?.budget?.total;
  return routeTotal != null
    ? { total: routeTotal, currency: "BYN" }
    : { total: trip.totalBudget ?? 0, currency: trip.currency ?? "BYN" };
}

export function useTripEstimateSummary(trip: Trip | null) {
  return useMemo(() => {
    if (!trip) {
      return { total: 0, currency: "BYN", perPerson: 0, pointCount: 0, participantCount: 1, hasData: false };
    }

    const participantCount = Math.max(1, trip.members?.length ?? 1);
    const pointCount = trip.route?.points?.length ?? trip.routePoints?.length ?? 0;

    const { total, currency } = tripEstimate(trip);
    const perPerson = participantCount > 0 ? Math.round(total / participantCount) : total;

    return {
      total,
      currency,
      perPerson,
      pointCount,
      participantCount,
      hasData: total > 0 || pointCount > 0,
    };
  }, [trip]);
}
