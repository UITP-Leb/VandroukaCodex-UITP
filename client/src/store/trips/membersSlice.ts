/** Members, invitations, preferences and live locations. */
import { api } from "../../lib/apiClient";
import { mapApiPreferences } from "./mapping";
import { getIsGuest } from "./session";
import type { TripsSlice } from "./state";
import type { MemberPreferences } from "../../types/trip";

export type InviteFailure = { email: string; status: "delivery_failed" | "group_full" };

/** Some people were not invited; everybody else on the list was. */
export class InviteDeliveryError extends Error {
  constructor(readonly failures: InviteFailure[]) {
    super(`Not invited: ${failures.map((failure) => failure.email).join(", ")}`);
  }
}

export const createMembersSlice: TripsSlice<
  | "removeMember"
  | "removePendingInvite"
  | "sendInvites"
  | "createInviteLink"
  | "updateMemberPreferences"
  | "setLiveLocation"
  | "removeLiveLocation"
  | "setLiveLocations"
> = (set, get) => ({
  removeMember: async (tripId, memberId) => {
    const isGuest = getIsGuest();
    if (!isGuest) {
      await api.delete(`/trips/${tripId}/members/${memberId}`);
    }
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId
          ? {
              ...t,
              members: (t.members ?? []).filter((m) => m.id !== memberId),
              participantIds: t.participantIds.filter((id) => id !== memberId),
            }
          : t
      ),
    }));
  },

  removePendingInvite: async (tripId, inviteIdOrEmail) => {
    const isGuest = getIsGuest();
    if (!isGuest) {
      const trip = get().getTripById(tripId);
      const invite = trip?.pendingInvites.find(
        (candidate) =>
          candidate.id === inviteIdOrEmail ||
          // An address may also have older, already closed invitations.
          (candidate.email === inviteIdOrEmail && candidate.status === "pending")
      );
      if (invite?.id) {
        await api.post(`/trips/${tripId}/invites/${encodeURIComponent(invite.id)}/revoke`, {});
      } else {
        await api.delete(`/trips/${tripId}/invites/${encodeURIComponent(inviteIdOrEmail)}`);
      }
    }
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId
          ? {
              ...t,
              pendingInvites: (t.pendingInvites ?? []).map((invite) =>
                invite.id === inviteIdOrEmail || (invite.email === inviteIdOrEmail && invite.status === "pending")
                  ? { ...invite, status: "revoked" as const, updatedAt: new Date().toISOString() }
                  : invite
              ),
            }
          : t
      ),
    }));
  },

  sendInvites: async (tripId, emails, options) => {
    const isGuest = getIsGuest();
    if (isGuest) {
      return;
    }
    const results = await api.post<{ results: Array<{ id: string; email: string | null; status: string; expiresAt?: string }> }>(
      `/trips/${tripId}/invite`,
      { emails, ...(options?.resend ? { resend: true } : {}) }
    );
    const failures = results.results.flatMap(({ email, status }): InviteFailure[] =>
      email && (status === "delivery_failed" || status === "group_full") ? [{ email, status }] : []
    );
    await get().syncTrip(tripId);
    if (failures.length > 0) throw new InviteDeliveryError(failures);
  },

  createInviteLink: async (tripId) => {
    const { id, url } = await api.post<{ id: string; url: string }>(`/trips/${tripId}/invite-link`, {});
    await get().syncTrip(tripId);
    return { id, url };
  },

  updateMemberPreferences: async (tripId, memberId, preferences) => {
    let saved: MemberPreferences | undefined = preferences;
    if (!getIsGuest()) {
      const answer = await api.patch<{ preferences: unknown }>(
        `/trips/${tripId}/members/${memberId}/preferences`,
        preferences
      );
      saved = mapApiPreferences(answer.preferences);
    }
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId
          ? {
              ...t,
              members: t.members.map((m) =>
                m.id === memberId ? { ...m, preferences: saved } : m
              ),
            }
          : t
      ),
    }));
  },

  setLiveLocation: (tripId, loc) => {
    set((state) => ({
      trips: state.trips.map((t) => {
        if (t.id !== tripId) return t;
        const locs = (t.liveLocations ?? []).filter((l) => l.userId !== loc.userId);
        return { ...t, liveLocations: [...locs, loc] };
      }),
    }));
  },

  removeLiveLocation: (tripId, userId) => {
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId
          ? { ...t, liveLocations: (t.liveLocations ?? []).filter((l) => l.userId !== userId) }
          : t
      ),
    }));
  },

  setLiveLocations: (tripId, locs) => {
    set((state) => ({
      trips: state.trips.map((t) => (t.id === tripId ? { ...t, liveLocations: locs } : t)),
    }));
  },
});
