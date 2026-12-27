/** Keeps the newest message in view and loads older ones at the top. */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useTripsStore } from "../../store/tripsStore";
import type { GroupChatRoom } from "./useGroupChatRoom";

const topIn = (container: HTMLElement, row: Element) =>
  row.getBoundingClientRect().top - container.getBoundingClientRect().top;

/** @param rowOffsetRef where a message of a long list stands when its row is not drawn */
export function useChatScroll(
  room: GroupChatRoom,
  isSearching: boolean,
  rowOffsetRef: RefObject<(messageId: string) => number | undefined>,
) {
  const { trip, messages, currentUserId, localOnly } = room;
  const loadMoreGroupMessages = useTripsStore((state) => state.loadMoreGroupMessages);
  const hasMore = trip?.chatHasMore ?? false;
  const [loadingMore, setLoadingMore] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [unreadSinceScroll, setUnreadSinceScroll] = useState(0);
  /** The visitor is at the end of the chat, which then follows everything that is added below. */
  const nearBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const lastMessageIdRef = useRef<string | null>(null);
  const smoothUntilRef = useRef(0);
  const placingRef = useRef(0);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);

  const scrollMessagesToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const container = messagesContainerRef.current;
    if (!container) return;
    if (behavior === "smooth") smoothUntilRef.current = performance.now() + 600;
    requestAnimationFrame(() => {
      container.scrollTo({ top: container.scrollHeight, behavior });
    });
  }, []);

  /** Stays at the end when the rows above it change their height. */
  const holdEnd = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container || !nearBottomRef.current) return;
    const isScrollingToNew = performance.now() < smoothUntilRef.current;
    container.scrollTo({ top: container.scrollHeight, behavior: isScrollingToNew ? "smooth" : "auto" });
  }, []);

  useEffect(() => {
    if (isSearching) return;
    const lastMessage = messages.at(-1);
    const lastId = lastMessage?.id ?? null;
    const isFirstView = lastMessageIdRef.current === null;
    const isNewMessage = lastId !== null && lastId !== lastMessageIdRef.current;
    lastMessageIdRef.current = lastId;

    if (!isNewMessage || isFirstView) {
      // Opened chat or unrelated re-render: snap to bottom without animation.
      const container = messagesContainerRef.current;
      if (container && nearBottomRef.current) {
        container.scrollTop = container.scrollHeight;
      }
      return;
    }

    if (nearBottomRef.current) {
      scrollMessagesToBottom();
    } else {
      const isOwn = lastMessage?.userId === currentUserId;
      if (isOwn) {
        // User just sent a message — always pin to bottom.
        nearBottomRef.current = true;
        setShowScrollToBottom(false);
        setUnreadSinceScroll(0);
        scrollMessagesToBottom();
      } else {
        setUnreadSinceScroll((prev) => prev + 1);
      }
    }
  }, [isSearching, messages, currentUserId, scrollMessagesToBottom]);

  // The trip summary and the cards of an answer get their rows after they are drawn.
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container || isSearching) return;
    const observer = new ResizeObserver(holdEnd);
    for (const element of [container, ...container.children]) observer.observe(element);
    return () => observer.disconnect();
  }, [holdEnd, isSearching, messages]);

  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container) return;

    const handleScroll = () => {
      const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      // The end also moves away when the rows of a long chat get their real height: only a visitor who
      // scrolls up leaves it.
      const hasMovedUp = container.scrollTop < lastScrollTopRef.current;
      lastScrollTopRef.current = container.scrollTop;
      const isNear = distanceFromBottom < 120 || (nearBottomRef.current && !hasMovedUp);
      nearBottomRef.current = isNear;
      setShowScrollToBottom(!isNear);
      if (isNear && unreadSinceScroll !== 0) {
        setUnreadSinceScroll(0);
      }
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    handleScroll();
    return () => container.removeEventListener("scroll", handleScroll);
  }, [trip?.id, unreadSinceScroll]);

  /** Moves a message to its place in the window and keeps it there while the rows around it get their height. */
  const placeMessage = (messageId: string, topFor: (row: HTMLElement) => number) => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const placing = ++placingRef.current;
    let framesLeft = 30;
    let framesInPlace = 0;
    nearBottomRef.current = false;
    const step = () => {
      if (placing !== placingRef.current) return;
      const before = container.scrollTop;
      const row = document.getElementById(`message-${messageId}`);
      if (row) container.scrollTop += topIn(container, row) - topFor(row);
      else container.scrollTop = rowOffsetRef.current(messageId) ?? before;
      framesInPlace = row && Math.abs(container.scrollTop - before) < 1 ? framesInPlace + 1 : 0;
      framesLeft -= 1;
      if (framesLeft > 0 && framesInPlace < 3) {
        requestAnimationFrame(step);
      } else if (container.scrollHeight - container.scrollTop - container.clientHeight < 120) {
        nearBottomRef.current = true;
      }
    };
    requestAnimationFrame(step);
  };

  const showMessage = (messageId: string) => {
    const container = messagesContainerRef.current;
    if (container && rowOffsetRef.current(messageId) !== undefined) {
      placeMessage(messageId, (row) => Math.max(0, (container.clientHeight - row.offsetHeight) / 2));
      return;
    }
    document.getElementById(`message-${messageId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const scrollToBottom = () => {
    placingRef.current += 1;
    nearBottomRef.current = true;
    setShowScrollToBottom(false);
    setUnreadSinceScroll(0);
    scrollMessagesToBottom();
  };

  const handleLoadMore = async () => {
    if (!trip || loadingMore || !hasMore) return;
    setLoadingMore(true);
    const container = messagesContainerRef.current;
    const prevHeight = container?.scrollHeight ?? 0;
    // The message that is being read keeps its place when older ones appear above it.
    const read: { id?: string; top: number } = { top: 0 };
    const noteReadMessage = () => {
      if (!container) return;
      const row = [...container.querySelectorAll<HTMLElement>('[id^="message-"]')].find(
        (item) => topIn(container, item) + item.offsetHeight > 0,
      );
      read.id = row?.id.slice("message-".length);
      read.top = row ? topIn(container, row) : 0;
    };
    noteReadMessage();
    container?.addEventListener("scroll", noteReadMessage, { passive: true });
    try {
      const loaded = localOnly
        ? false
        : room.connection.loadMoreMessages
          ? await room.connection.loadMoreMessages()
          : await loadMoreGroupMessages(trip.id);
      // At the end of the chat the end itself is held.
      if (loaded && container && !nearBottomRef.current) {
        if (read.id) {
          const { id, top } = read;
          placeMessage(id, () => top);
        } else {
          requestAnimationFrame(() => {
            container.scrollTop += container.scrollHeight - prevHeight;
          });
        }
      }
    } finally {
      container?.removeEventListener("scroll", noteReadMessage);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    const container = messagesContainerRef.current;
    if (!sentinel || !container || !hasMore || isSearching) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void handleLoadMore();
      },
      { root: container, threshold: 0.1 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasMore, isSearching, trip?.id]);

  return {
    messagesContainerRef,
    loadMoreSentinelRef,
    hasMore,
    loadingMore,
    loadMore: handleLoadMore,
    showScrollToBottom,
    unreadSinceScroll,
    scrollToBottom,
    /** Goes to a message that another one quotes. */
    showMessage,
    holdEnd,
    /** Follows new content only while the visitor is at the end of the chat. */
    followIfNearBottom: useCallback(() => {
      if (nearBottomRef.current) scrollMessagesToBottom();
    }, [scrollMessagesToBottom]),
  };
}

export type ChatScroll = ReturnType<typeof useChatScroll>;
