"use client";

import EventDetail, { EventNotFound } from "./pages/EventDetail";
import { LandingFrame } from "./LandingFrame";
import type { AppEvent } from "./data/eventsData";

export function LandingEventDetail({ id, known }: { id: string; known: AppEvent | null }) {
  return (
    <LandingFrame>
      <EventDetail id={id} known={known} />
    </LandingFrame>
  );
}

export function LandingEventNotFound() {
  return (
    <LandingFrame>
      <EventNotFound />
    </LandingFrame>
  );
}
