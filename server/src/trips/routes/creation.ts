import { Router, type Response } from "express";
import { z } from "zod";
import type { AuthedRequest } from "../../auth/middleware.js";
import { assertTripMember } from "../access.js";
import { touchTrip } from "../onboarding.js";
import { hub } from "../../ws/hub.js";
import {
  ImpossibleTripAnswersError,
  OnboardingAlreadyCompletedError,
  creationStateForRole,
  ensureTripCreationState,
  patchTripCreationState,
  saveTripCreationState,
  tripCreationStateSchema,
  type TripCreationState,
} from "../creationState.js";

export const creationRouter = Router({ mergeParams: true });

creationRouter.get("/", async (req: AuthedRequest, res) => {
  const tripId = req.params.tripId!;
  const access = await assertTripMember(tripId, req.user!.sub);
  if (!access) return res.status(404).json({ error: "Trip not found" });

  const state = await ensureTripCreationState(tripId);
  res.json(creationStateForRole(state, access.role));
});

function announceCreationState(tripId: string, organizerId: string, state: TripCreationState, updatedBy: string) {
  const message = (creationState: TripCreationState) => ({ type: "creation_state_updated", creationState, updatedBy });
  hub.sendToUsers(tripId, [organizerId], message(state));
  hub.broadcast(tripId, message(creationStateForRole(state, "member")), { exceptUser: organizerId });
}

const replaceSchema = tripCreationStateSchema;

function organizerRequired(res: Response) {
  return res.status(403).json({
    error: "Only the organizer can change how the trip was planned",
    code: "ORGANIZER_REQUIRED",
  });
}

function saveFailed(res: Response, error: unknown) {
  if (error instanceof ImpossibleTripAnswersError) {
    return res.status(400).json({ error: error.message, code: error.code });
  }
  if (!(error instanceof OnboardingAlreadyCompletedError)) throw error;
  return res.status(409).json({ error: error.message, code: error.code });
}

/** The answers of the wizard belong to the organizer. A member only hides suggestions on the route. */
const MEMBER_ROUTE_FIELDS = ["dismissedSuggestedPlaceIds", "dismissedSuggestedEventIds"];

function memberPatch(patch: Record<string, unknown>): Record<string, unknown> | null {
  if (Object.keys(patch).some((key) => key !== "routePlanning")) return null;
  const planning = z.record(z.unknown()).safeParse(patch.routePlanning);
  if (!planning.success) return null;
  const allowed = Object.entries(planning.data).filter(([key]) => MEMBER_ROUTE_FIELDS.includes(key));
  return allowed.length > 0 ? { routePlanning: Object.fromEntries(allowed) } : null;
}

creationRouter.put("/", async (req: AuthedRequest, res) => {
  const tripId = req.params.tripId!;
  const access = await assertTripMember(tripId, req.user!.sub);
  if (!access) return res.status(404).json({ error: "Trip not found" });
  if (access.role !== "organizer") return organizerRequired(res);

  const parsed = replaceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payload" });

  let saved;
  try {
    saved = await saveTripCreationState(tripId, parsed.data);
  } catch (error) {
    return saveFailed(res, error);
  }
  await touchTrip(tripId);
  announceCreationState(tripId, access.trip.owner_id, saved, req.user!.sub);
  res.json(creationStateForRole(saved, access.role));
});

creationRouter.patch("/", async (req: AuthedRequest, res) => {
  const tripId = req.params.tripId!;
  const access = await assertTripMember(tripId, req.user!.sub);
  if (!access) return res.status(404).json({ error: "Trip not found" });

  const patch = z.record(z.unknown()).safeParse(req.body);
  if (!patch.success) return res.status(400).json({ error: "Invalid payload" });
  const allowed = access.role === "organizer" ? patch.data : memberPatch(patch.data);
  if (!allowed) return organizerRequired(res);

  let saved;
  try {
    saved = await patchTripCreationState(tripId, allowed);
  } catch (error) {
    return saveFailed(res, error);
  }
  await touchTrip(tripId);
  announceCreationState(tripId, access.trip.owner_id, saved, req.user!.sub);
  res.json(creationStateForRole(saved, access.role));
});
