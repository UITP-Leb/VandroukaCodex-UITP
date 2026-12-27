import { create } from "zustand";
import { persist } from "zustand/middleware";
import { ApiError, api } from "@/lib/apiClient";
import { accountEpoch, onAccountChange } from "./accountState";

export interface FriendModel {
  id: string;
  name: string;
  email: string;
  note: string;
  shared: number;
  /** Empty without a picture: `Avatar` draws the initials itself. */
  avatar?: string | null;
  online?: boolean;
  away?: boolean;
  inviteToken?: string;
}

export interface FriendInvite {
  token: string;
  inviterName: string;
  inviterEmail: string;
  inviterAvatar?: string | null;
  url: string;
  createdAt: string;
}

export interface FriendRequest {
  token: string;
  inviterId: string;
  inviterName: string;
  inviterEmail: string;
  inviterAvatar?: string | null;
  inviteeEmail: string;
  createdAt: string;
  expiresAt: string;
}

/** `invalid` is the answer of the server about the link; `unavailable` means there was no answer. */
export type FriendLinkProblem = "invalid" | "unavailable";
export type PreviewInviteResult = { ok: true; request: FriendRequest } | { ok: false; code: FriendLinkProblem };
export type AcceptInviteResult = { ok: true; friend: FriendModel } | { ok: false; code: FriendLinkProblem };

interface FriendsStoreState {
  friends: FriendModel[];
  outgoingInvites: FriendInvite[];
  incomingRequests: FriendRequest[];
  loadRemoteFriends: () => Promise<void>;
  removeFriend: (friendId: string) => void;
  sendFriendRequest: (email: string) => Promise<void>;
  acceptFriendRequest: (token: string) => Promise<FriendModel | null>;
  declineFriendRequest: (token: string) => Promise<void>;
  createInviteLink: () => Promise<FriendInvite>;
  previewInvite: (token: string) => Promise<PreviewInviteResult>;
  acceptInvite: (token: string) => Promise<AcceptInviteResult>;
  declineInvite: (token: string) => Promise<void>;
}

function linkProblem(error: unknown): FriendLinkProblem {
  return error instanceof ApiError && [400, 404, 409].includes(error.status) ? "invalid" : "unavailable";
}

function addLocalFriend(friends: FriendModel[], friend: FriendModel): FriendModel[] {
  const exists = friends.some((current) => current.id === friend.id || current.email.toLowerCase() === friend.email.toLowerCase());
  return exists ? friends : [friend, ...friends];
}

export const useFriendsStore = create<FriendsStoreState>()(
  persist(
    (set) => ({
      friends: [],
      outgoingInvites: [],
      incomingRequests: [],
      loadRemoteFriends: async () => {
        const account = accountEpoch();
        try {
          const [remote, invites, requests] = await Promise.all([
            api.get<FriendModel[]>("/friends"),
            api.get<FriendInvite[]>("/friends/invites"),
            api.get<FriendRequest[]>("/friends/requests"),
          ]);
          if (account !== accountEpoch()) return;
          set({ friends: remote, outgoingInvites: invites, incomingRequests: requests });
        } catch {
          // Keep the last known state during a transient backend failure.
        }
      },
      removeFriend: (friendId) =>
        set((state) => {
          void api.delete(`/friends/${encodeURIComponent(friendId)}`).catch(() => undefined);
          return { friends: state.friends.filter((friend) => friend.id !== friendId) };
        }),
      sendFriendRequest: async (email) => {
        const answer = await api.post<{ friend?: FriendModel | null }>("/friends/requests", { email: email.trim().toLowerCase() });
        const friend = answer?.friend;
        // Do not add the recipient to friends before they explicitly accept.
        // The answer names a friend only when the same person had already asked first.
        if (friend) {
          set((state) => ({
            friends: addLocalFriend(state.friends, friend),
            incomingRequests: state.incomingRequests.filter((request) => request.inviterId !== friend.id),
          }));
        }
      },
      acceptFriendRequest: async (token) => {
        const response = await api.post<{ friend: FriendModel | null }>(
          `/friends/requests/${encodeURIComponent(token)}/accept`,
          {},
        );
        set((state) => ({
          friends: response.friend ? addLocalFriend(state.friends, response.friend) : state.friends,
          incomingRequests: state.incomingRequests.filter((request) => request.token !== token),
        }));
        return response.friend;
      },
      declineFriendRequest: async (token) => {
        await api.post(`/friends/requests/${encodeURIComponent(token)}/decline`, {});
        set((state) => ({ incomingRequests: state.incomingRequests.filter((request) => request.token !== token) }));
      },
      createInviteLink: async () => {
        const invite = await api.post<FriendInvite>("/friends/invites", {});
        set((state) => ({ outgoingInvites: [invite, ...state.outgoingInvites].slice(0, 10) }));
        return invite;
      },
      previewInvite: async (token) => {
        try {
          return { ok: true, request: await api.get<FriendRequest>(`/friends/invites/${encodeURIComponent(token)}`) };
        } catch (error) {
          return { ok: false, code: linkProblem(error) };
        }
      },
      acceptInvite: async (token) => {
        try {
          const { friend } = await api.post<{ friend: FriendModel }>(
            `/friends/invites/${encodeURIComponent(token)}/accept`,
            {},
          );
          set((state) => ({ friends: addLocalFriend(state.friends, friend) }));
          return { ok: true, friend };
        } catch (error) {
          return { ok: false, code: linkProblem(error) };
        }
      },
      declineInvite: async (token) => {
        try {
          await api.post(`/friends/invites/${encodeURIComponent(token)}/decline`, {});
        } catch {
          // Closing the link is enough: without an acceptance there is no friendship.
        }
      },
    }),
    {
      name: "vandrouka-friends-v1",
      version: 1,
    },
  ),
);

onAccountChange(() => useFriendsStore.setState({ friends: [], outgoingInvites: [], incomingRequests: [] }));
