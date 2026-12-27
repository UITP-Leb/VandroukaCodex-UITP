/** API responses turned into the browser's trip. */
import { toDateInputValue } from "../../lib/dateUtils";
import { sanitizeTripMembers } from "../../lib/tripMembers";
import type { ChatMessage, ChatAttachment, GroupMessage, MemberPreferences, Poll, Trip, TripMember } from "../../types/trip";

export const WELCOME_MESSAGE: ChatMessage = {
  id: "welcome",
  role: "assistant",
  content: `Привет! 👋 Я **Алеся, AI-гид BELTRIP** по Беларуси.\n\nОтвечу на вопросы о вашем текущем маршруте, местах и логистике поездки.\n\nУпомяните @Алесю в чате, когда понадобится туристическая справка или совет по текущему плану. 🗺️`,
  at: Date.now(),
};

/** The column is an empty object until somebody fills the form in. */
export function mapApiPreferences(raw: unknown): MemberPreferences | undefined {
  const saved = (raw ?? {}) as Partial<MemberPreferences>;
  if (Object.keys(saved).length === 0) return undefined;
  return {
    dietaryRestrictions: saved.dietaryRestrictions ?? "",
    activityLevel: saved.activityLevel ?? "medium",
    bringing: saved.bringing ?? "",
    notes: saved.notes ?? "",
  };
}

export function mapApiMember(m: Record<string, unknown>) {
  return {
    id: m.id as string,
    membershipId: m.membershipId as string | undefined,
    name: m.name as string,
    email: m.email as string,
    avatar: m.avatar as string | undefined,
    role: m.role as TripMember["role"],
    joinedAt: (m.joinedAt ?? m.joined_at) as string,
    status: m.status as TripMember["status"] | undefined,
    preferences: mapApiPreferences(m.preferences),
  };
}

export function mapApiMessage(m: Record<string, unknown>): GroupMessage {
  return {
    id: m.id as string,
    userId: m.user_id as string,
    text: m.text as string,
    timestamp: m.created_at as string,
    type: (m.type as GroupMessage["type"]) ?? "user",
    authorRole: m.author_role as GroupMessage["authorRole"],
    replyTo: (m.reply_to as string | null) ?? undefined,
    reactions: (m.reactions as GroupMessage["reactions"]) ?? [],
    poll: (m.poll as Poll | null) ?? undefined,
    userName: m.user_name as string | undefined,
    userAvatar: m.user_avatar as string | undefined,
    attachments: (m.attachments as ChatAttachment[] | undefined) ?? undefined,
    editedAt: (m.edited_at as string | null) ?? undefined,
  };
}

/** Keep in-flight local messages when a fetch races with a new AI reply. */
export function mergeGroupMessages(server: GroupMessage[], existing: GroupMessage[]): GroupMessage[] {
  const byId = new Map<string, GroupMessage>();
  for (const message of server) byId.set(message.id, message);
  for (const message of existing) {
    if (!byId.has(message.id)) byId.set(message.id, message);
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
}

/** Local notes ("the answer was not saved") have readable ids, everything the server stores has a UUID. */
const isStoredMessage = (message: GroupMessage) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(message.id);

/**
 * Joins the newest page of the history with the messages on the screen.
 * `known` are the messages that were there when the page was requested: what the page should contain
 * and does not was deleted meanwhile.
 */
export function applyLatestPage(
  trip: Pick<Trip, "groupMessages" | "chatNextCursor">,
  page: GroupMessage[],
  nextCursor: string | null,
  known: ReadonlySet<string>,
): Required<Pick<Trip, "groupMessages" | "chatHasMore">> & Pick<Trip, "chatNextCursor"> {
  const onPage = new Set(page.map((message) => message.id));
  const pageStart = nextCursor ? new Date(page[0]?.timestamp ?? 0).getTime() : -Infinity;
  const isBeforePage = (message: GroupMessage) =>
    !onPage.has(message.id) && new Date(message.timestamp).getTime() <= pageStart;
  // More was missed than one page holds: older messages would hide the gap, so they are loaded again on demand.
  const hasGap = Boolean(nextCursor) && !trip.groupMessages.some((message) => onPage.has(message.id));
  const kept = trip.groupMessages
    .filter((message) => !hasGap || !isBeforePage(message))
    .map((message) =>
      known.has(message.id) && !onPage.has(message.id) && !isBeforePage(message) && isStoredMessage(message)
        ? { ...message, text: "", type: "system" as const, deleted: true }
        : message,
    );
  const keepsOlder = trip.chatNextCursor !== undefined && kept.some(isBeforePage);
  const cursor = keepsOlder ? trip.chatNextCursor : nextCursor;
  return { groupMessages: mergeGroupMessages(page, kept), chatNextCursor: cursor, chatHasMore: Boolean(cursor) };
}

/** What a trip from the server does not contain: it comes from the chat. */
export function keepChatState(trip: Trip) {
  const { groupMessages, groupMessagesLoading, chatNextCursor, chatHasMore, lastReadMessageId, chatUnread, liveLocations } = trip;
  return { groupMessages, groupMessagesLoading, chatNextCursor, chatHasMore, lastReadMessageId, chatUnread, liveLocations };
}

export function mapApiTrip(apiTrip: any): Trip {
  const rawMembers = (apiTrip.members ?? []).map(mapApiMember);
  const members = sanitizeTripMembers(rawMembers);
  return {
    id: apiTrip.id,
    ownerId: apiTrip.owner_id,
    name: apiTrip.name,
    description: apiTrip.description ?? "",
    note: apiTrip.note ?? "",
    startDate: toDateInputValue(apiTrip.start_date) || undefined,
    endDate: toDateInputValue(apiTrip.end_date) || undefined,
    createdAt: apiTrip.created_at,
    updatedAt: apiTrip.updated_at,
    aiMessages: [WELCOME_MESSAGE],
    route: apiTrip.route ?? null,
    groupMessages: [],
    routePoints: [],
    totalBudget: Number(apiTrip.total_budget ?? 0),
    currency: apiTrip.currency ?? undefined,
    bookings: [],
    participantIds: members.map((m) => m.id),
    members,
    pendingInvites: (apiTrip.pending_invites ?? []).map((i: any) => ({
      id: i.id,
      email: i.email,
      status: i.status,
      expiresAt: i.expiresAt ?? i.expires_at,
      createdAt: i.createdAt ?? i.created_at,
      updatedAt: i.updatedAt ?? i.updated_at,
      deliveryFailed: i.deliveryFailed === true,
    })),
    tasks: [],
    liveLocations: [],
    activityVotes: {},
    itinerary: {},
    workspaceMode: apiTrip.workspace_mode ?? undefined,
    groupStatus: apiTrip.group_status ?? apiTrip.permissions?.group_status ?? "active",
    permissions: apiTrip.permissions ?? undefined,
    creationState: apiTrip.creationState ?? apiTrip.creation_state ?? undefined,
    locationPreviews: (apiTrip.locationPreviews ?? apiTrip.location_previews ?? []).map(
      (preview: { id?: string; name?: string; image?: string }) => ({
        id: preview.id ?? preview.name ?? "",
        name: preview.name ?? "",
        image: preview.image ?? undefined,
      }),
    ),
  };
}
