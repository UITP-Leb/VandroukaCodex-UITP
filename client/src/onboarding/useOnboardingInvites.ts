import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/lib/apiClient";
import { showToast } from "@/lib/toast";
import { isDemoInviteEmail } from "@/lib/tripMembers";
import { InviteDeliveryError, type InviteFailure } from "@/store/trips/membersSlice";
import { useTripsStore, type Trip } from "@/store/tripsStore";
import type { OnboardingEmailInvite, OnboardingParticipant, OnboardingState } from "./onboardingTypes";

const GROUP_SIZE = 8;

const addressOf = (person: { email?: string | null }) => person.email?.trim().toLowerCase() ?? "";

export function isGroupFullError(error: unknown): boolean {
  if (error instanceof InviteDeliveryError) return error.failures.some((failure) => failure.status === "group_full");
  return error instanceof ApiError && error.body?.code === "GROUP_FULL";
}

function invitedAddresses(state: OnboardingState): string[] {
  const addresses = [...state.selectedFriends, ...state.emailInvites].map(addressOf);
  return [...new Set(addresses)].filter((email) => email && !isDemoInviteEmail(email));
}

/** Keeps the invitations of the draft trip in step with the people chosen in the wizard. */
export function useOnboardingInvites({
  state,
  setState,
  draftTripId,
  draftTripIdRef,
  runWithDraftTrip,
}: {
  state: OnboardingState;
  setState: Dispatch<SetStateAction<OnboardingState>>;
  draftTripId: string | null;
  draftTripIdRef: MutableRefObject<string | null>;
  runWithDraftTrip: <T>(snapshot: OnboardingState, action: (tripId: string) => Promise<T>) => Promise<T>;
}) {
  const { t } = useTranslation();
  const sendInvites = useTripsStore((s) => s.sendInvites);
  const removePendingInvite = useTripsStore((s) => s.removePendingInvite);
  const draftTrip = useTripsStore((s) => s.trips.find((trip) => trip.id === draftTripId));

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  /** Addresses that need no message any more, and the ones whose message did not leave. */
  const sentRef = useRef(new Set<string>());
  const failedRef = useRef<ReadonlySet<string>>(new Set());
  const [failedInvites, setFailedInvites] = useState(failedRef.current);
  const updateFailed = useCallback((next: ReadonlySet<string>) => {
    failedRef.current = next;
    setFailedInvites(next);
  }, []);

  // One at a time: a cancelled invitation must not overtake the request that creates it.
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = queueRef.current.then(task);
    queueRef.current = run.catch(() => undefined);
    return run;
  }, []);
  const invitesSettled = useCallback(() => queueRef.current, []);

  /** Call for a restored draft, so that nobody gets a second message or is asked again after a refusal. */
  const rememberInvited = useCallback((trip: Trip) => {
    const seen = new Set<string>();
    // The newest invitation of an address comes first and decides.
    for (const invite of trip.pendingInvites) {
      const email = addressOf(invite);
      if (seen.has(email)) continue;
      seen.add(email);
      if (invite.status !== "expired" && !invite.deliveryFailed) sentRef.current.add(email);
    }
    for (const member of trip.members) sentRef.current.add(addressOf(member));
  }, []);

  const reportFailures = useCallback((failures: InviteFailure[]) => {
    failures.forEach((failure) => sentRef.current.delete(failure.email));
    const withoutPlace = new Set(failures.filter((f) => f.status === "group_full").map((f) => f.email));
    if (withoutPlace.size > 0) {
      setState((s) => ({
        ...s,
        selectedFriends: s.selectedFriends.filter((friend) => !withoutPlace.has(addressOf(friend))),
        emailInvites: s.emailInvites.filter((invite) => !withoutPlace.has(addressOf(invite))),
      }));
      showToast.error(t("tripWorkspace.group.groupFull"));
    }
    const undelivered = failures.filter((f) => f.status === "delivery_failed").map((f) => f.email);
    if (undelivered.length > 0) {
      updateFailed(new Set([...failedRef.current, ...undelivered]));
      const names = undelivered.map((email) =>
        stateRef.current.selectedFriends.find((friend) => addressOf(friend) === email)?.name ?? email);
      showToast.error(t("onboarding.inviteNotSent", { names: names.join(", ") }));
    }
  }, [setState, t, updateFailed]);

  /** Invites the chosen people who have not been invited yet. */
  const syncInvites = useCallback((tripId: string) => enqueue(async () => {
    if (stateRef.current.tripType !== "friends") return;
    const fresh = invitedAddresses(stateRef.current)
      .filter((email) => !sentRef.current.has(email) && !failedRef.current.has(email));
    for (let from = 0; from < fresh.length; from += GROUP_SIZE) {
      const batch = fresh.slice(from, from + GROUP_SIZE);
      batch.forEach((email) => sentRef.current.add(email));
      try {
        await sendInvites(tripId, batch);
      } catch (error) {
        console.warn("[onboarding] friend invite sync failed", error);
        const status = isGroupFullError(error) ? "group_full" : "delivery_failed";
        reportFailures(error instanceof InviteDeliveryError ? error.failures : batch.map((email) => ({ email, status })));
      }
    }
  }), [enqueue, reportFailures, sendInvites]);

  /** Also repeats an invitation that was not delivered. */
  const addFriend = useCallback((friend: OnboardingParticipant) => {
    const email = addressOf(friend);
    const isRetry = failedRef.current.has(email);
    sentRef.current.delete(email);
    updateFailed(new Set([...failedRef.current].filter((address) => address !== email)));
    setState((s) => s.selectedFriends.some((item) => item.id === friend.id)
      ? s
      : { ...s, selectedFriends: [...s.selectedFriends, friend] });
    if (isRetry && draftTripIdRef.current) void syncInvites(draftTripIdRef.current);
  }, [draftTripIdRef, setState, syncInvites, updateFailed]);

  const cancelInvite = useCallback(async (tripId: string, friend: OnboardingParticipant) => {
    const email = addressOf(friend);
    const isInvited = sentRef.current.has(email) || failedRef.current.has(email);
    if (!isInvited || stateRef.current.emailInvites.some((invite) => addressOf(invite) === email)) return;
    const forget = () => {
      sentRef.current.delete(email);
      updateFailed(new Set([...failedRef.current].filter((address) => address !== email)));
    };
    try {
      await removePendingInvite(tripId, email);
      forget();
    } catch (error) {
      const isClosed = error instanceof ApiError && (error.status === 404 || error.status === 409);
      const { getTripById, syncTrip } = useTripsStore.getState();
      if (isClosed) await syncTrip(tripId);
      const hasJoined = getTripById(tripId)?.members.some((member) => addressOf(member) === email) ?? false;
      if (isClosed && !hasJoined) return forget();
      setState((s) => s.selectedFriends.some((item) => item.id === friend.id)
        ? s
        : { ...s, selectedFriends: [...s.selectedFriends, friend] });
      showToast.error(t(hasJoined ? "tripWorkspace.group.alreadyMember" : "onboarding.inviteRevokeFailed"));
    }
  }, [removePendingInvite, setState, t, updateFailed]);

  /** Takes the friends out of the trip and cancels the invitations they already have. */
  const removeFriends = useCallback((friends: OnboardingParticipant[]) => {
    const ids = new Set(friends.map((friend) => friend.id));
    setState((s) => ({ ...s, selectedFriends: s.selectedFriends.filter((friend) => !ids.has(friend.id)) }));
    void enqueue(async () => {
      if (!draftTripIdRef.current) return;
      for (const friend of friends) await cancelInvite(draftTripIdRef.current, friend);
    });
  }, [cancelInvite, draftTripIdRef, enqueue, setState]);

  /** For a solo trip: the server cancels the invitations together with the change of the trip type. */
  const forgetInvites = useCallback(() => {
    sentRef.current.clear();
    updateFailed(new Set());
  }, [updateFailed]);

  const addEmailInvite = useCallback(async (invite: OnboardingEmailInvite) => {
    const email = addressOf(invite);
    const isListed = (s: OnboardingState) => s.emailInvites.some((item) => addressOf(item) === email);
    if (isListed(stateRef.current)) return;
    if (!isDemoInviteEmail(email)) {
      await enqueue(() => runWithDraftTrip(stateRef.current, (tripId) => sendInvites(tripId, [email])));
      sentRef.current.add(email);
    }
    // The person may have moved on meanwhile: add the address and keep everything else.
    setState((s) => s.tripType !== "friends" || isListed(s) ? s : { ...s, emailInvites: [...s.emailInvites, invite] });
  }, [enqueue, runWithDraftTrip, sendInvites, setState]);

  const linkRef = useRef<{ tripId: string; id: string; url: string } | null>(null);
  /** An unused link is given out again: every new one takes a place in the group. */
  const createInviteLink = useCallback(async (): Promise<{ url: string; reused: boolean }> => {
    const issued = linkRef.current;
    if (issued && issued.tripId === draftTripIdRef.current) {
      const { getTripById, syncTrip } = useTripsStore.getState();
      await syncTrip(issued.tripId);
      const invite = getTripById(issued.tripId)?.pendingInvites.find((item) => item.id === issued.id);
      if (invite?.status === "pending") return { url: issued.url, reused: true };
    }
    const link = await runWithDraftTrip(stateRef.current, async (tripId) => ({
      tripId,
      ...(await useTripsStore.getState().createInviteLink(tripId)),
    }));
    linkRef.current = link;
    return { url: link.url, reused: false };
  }, [draftTripIdRef, runWithDraftTrip]);

  /** Places left in the group next to the organizer, the chosen people and the open invitations. */
  const freePlaces = useMemo(() => {
    const taken = new Set([...state.selectedFriends, ...state.emailInvites].map((person) => addressOf(person) || person.id));
    for (const member of draftTrip?.members ?? []) {
      if (member.id !== draftTrip?.ownerId) taken.add(addressOf(member) || member.id);
    }
    for (const invite of draftTrip?.pendingInvites ?? []) {
      if (invite.status === "pending") taken.add(addressOf(invite) || invite.id);
    }
    return Math.max(0, GROUP_SIZE - 1 - taken.size);
  }, [draftTrip, state.emailInvites, state.selectedFriends]);

  return {
    failedInvites,
    freePlaces,
    addFriend,
    removeFriends,
    addEmailInvite,
    createInviteLink,
    syncInvites,
    rememberInvited,
    forgetInvites,
    invitesSettled,
  };
}
