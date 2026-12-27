/** Writing a message: text, mentions, replies and sending. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ALESYA_ID, ALESYA_MENTION, ALESYA_NAME, addressesAlesya } from "../../lib/alesyaMentions";
import { ApiError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { useTripsStore, type GroupMessage } from "../../store/tripsStore";
import type { AlesyaInChat } from "./useAlesyaInChat";
import type { ChatScroll } from "./useChatScroll";
import type { GroupChatRoom } from "./useGroupChatRoom";
import { sendKey, type FailedSend } from "./sendKey";

interface ChatComposerOptions {
  isOpen: boolean;
  onOpen?: () => void;
  onRegisterSend?: (send: (text: string) => void) => void;
  prefill: string | null;
  onPrefillUsed?: () => void;
  /** Tells the unfinished messages of different chats and visitors apart. */
  draftKey: string;
}

interface Draft {
  text: string;
  replyTo: GroupMessage | null;
  failed: FailedSend | null;
}

/** Unfinished messages of the chats that are closed at the moment. */
const drafts = new Map<string, Draft>();

export function useChatComposer(
  room: GroupChatRoom,
  scroll: ChatScroll,
  alesya: AlesyaInChat,
  { isOpen, onOpen, onRegisterSend, prefill, onPrefillUsed, draftKey }: ChatComposerOptions,
) {
  const { t } = useTranslation();
  const { trip, user, currentUserId, localOnly, canTriggerAlesya, connection, participants } = room;
  const addGroupMessage = useTripsStore((state) => state.addGroupMessage);
  const [input, setInput] = useState(() => drafts.get(draftKey)?.text ?? "");
  const [sendError, setSendError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState(() => drafts.get(draftKey)?.replyTo ?? null);
  const pickedAlesya = useRef(false);
  const failedSend = useRef(drafts.get(draftKey)?.failed ?? null);
  const [deliveredMessages, setDeliveredMessages] = useState<Set<string>>(new Set());
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (input || replyingTo) drafts.set(draftKey, { text: input, replyTo: replyingTo, failed: failedSend.current });
    else drafts.delete(draftKey);
  }, [draftKey, input, replyingTo]);

  useEffect(() => {
    if (!prefill || !isOpen) return;
    setInput((current) => {
      if (current.endsWith(prefill)) return current;
      return /\S$/.test(current) ? `${current} ${prefill}` : `${current}${prefill}`;
    });
    setMentionQuery(null);
    onPrefillUsed?.();
    setTimeout(() => textareaRef.current?.focus(), 80);
  }, [prefill, isOpen, onPrefillUsed]);

  useEffect(() => {
    if (isOpen) {
      onOpen?.();
      setTimeout(() => textareaRef.current?.focus(), 120);
    }
  }, [isOpen, onOpen]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const onFocus = () => {
      document.body.dataset.chatFocused = "true";
    };
    const onBlur = () => {
      delete document.body.dataset.chatFocused;
    };
    textarea.addEventListener("focus", onFocus);
    textarea.addEventListener("blur", onBlur);
    return () => {
      textarea.removeEventListener("focus", onFocus);
      textarea.removeEventListener("blur", onBlur);
      delete document.body.dataset.chatFocused;
    };
  }, []);

  useEffect(() => {
    if (!textareaRef.current) return;
    textareaRef.current.style.height = "auto";
    textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 112)}px`;
  }, [input]);

  useEffect(() => {
    return () => {
      if (typingTimer.current) clearTimeout(typingTimer.current);
    };
  }, []);

  const mentionSuggestions = useMemo(() => {
    if (mentionQuery === null) return [];
    const normalizedQuery = mentionQuery.toLowerCase();
    const human = participants.filter(
      (participant) =>
        participant.id !== currentUserId &&
        participant.id !== ALESYA_ID &&
        participant.name.toLowerCase().includes(normalizedQuery),
    );
    const aiMatches = canTriggerAlesya && ALESYA_NAME.toLowerCase().includes(normalizedQuery);
    const aiEntry = aiMatches ? [{ id: ALESYA_ID, name: ALESYA_NAME, avatar: undefined as string | undefined }] : [];
    return [...aiEntry, ...human];
  }, [participants, currentUserId, mentionQuery, canTriggerAlesya]);

  const handleInputChange = (value: string) => {
    setInput(value);
    setSendError(null);
    if (!value.trim()) {
      failedSend.current = null;
      pickedAlesya.current = false;
    }

    const cursorPos = textareaRef.current?.selectionStart ?? value.length;
    const textBeforeCursor = value.slice(0, cursorPos);
    const mentionMatch = textBeforeCursor.match(/@([\p{L}\p{N}_-]*)$/u);
    setMentionQuery(mentionMatch ? mentionMatch[1] : null);

    if (value.trim()) {
      connection.sendTyping();
      if (typingTimer.current) clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => connection.sendStopTyping(), 2000);
    } else {
      connection.sendStopTyping();
    }
  };

  const handleSelectMention = (name: string, id: string) => {
    const cursorPos = textareaRef.current?.selectionStart ?? input.length;
    const textBeforeCursor = input.slice(0, cursorPos);
    const textAfterCursor = input.slice(cursorPos);
    const replaced = textBeforeCursor.replace(/@([\p{L}\p{N}_-]*)$/u, `@${name}, `);
    // A member picked in place of the assistant takes that choice back.
    const otherText = textBeforeCursor.replace(/@([\p{L}\p{N}_-]*)$/u, "") + textAfterCursor;
    pickedAlesya.current = id === ALESYA_ID || (pickedAlesya.current && ALESYA_MENTION.test(otherText));
    setInput(replaced + textAfterCursor);
    setMentionQuery(null);
    setTimeout(() => {
      if (!textareaRef.current) return;
      textareaRef.current.focus();
      textareaRef.current.setSelectionRange(replaced.length, replaced.length);
    }, 0);
  };

  /** Puts text at the cursor and moves the cursor behind it. */
  const insertAtCursor = (text: string) => {
    const pos = textareaRef.current?.selectionStart ?? input.length;
    setInput(`${input.slice(0, pos)}${text}${input.slice(pos)}`);
    setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(pos + text.length, pos + text.length);
    }, 0);
  };

  const handleSend = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || isSending) return;
    if (room.guestIsBlocked()) return;
    if (!trip) {
      showToast.error(t("groupChatExtra.noActiveTrip"));
      return;
    }
    const picked = textOverride === undefined && pickedAlesya.current;
    const asksAlesya = addressesAlesya(text, participants.filter(({ id }) => id !== currentUserId), picked);
    if (asksAlesya && !canTriggerAlesya) {
      showToast.error(t("subscription.alesyaPaidOnly"));
      return;
    }

    const replyTarget = replyingTo;
    const content = JSON.stringify([text, replyTarget?.id]);
    const messageKey = sendKey(content, failedSend.current);
    failedSend.current = null;
    pickedAlesya.current = false;
    setInput("");
    setReplyingTo(null);
    setMentionQuery(null);
    setSendError(null);
    setIsSending(true);
    connection.sendStopTyping();
    if (asksAlesya) {
      alesya.setTyping(true);
      scroll.scrollToBottom();
    }

    try {
      if (localOnly) {
        const messageId = `local-${Date.now()}`;
        addGroupMessage(trip.id, {
          id: messageId,
          userId: currentUserId,
          userName: user?.name ?? t("common.you"),
          userAvatar: user?.avatar,
          text,
          timestamp: new Date().toISOString(),
          type: "user",
          replyTo: replyTarget?.id,
          reactions: [],
        });
        setDeliveredMessages((prev) => new Set(prev).add(messageId));

        if (asksAlesya) alesya.reply(text);
      } else {
        const message = await connection.sendMessage(text, replyTarget?.id, messageKey);
        if (message?.id) {
          setDeliveredMessages((prev) => new Set(prev).add(message.id));
        }

        if (asksAlesya) alesya.reply(text);
      }
    } catch (error) {
      if (asksAlesya) alesya.setTyping(false);
      // The server may have saved it: the same key keeps a second attempt from posting it twice.
      failedSend.current = { key: messageKey, content };
      drafts.set(draftKey, { text, replyTo: replyTarget, failed: failedSend.current });
      pickedAlesya.current = picked;
      setInput(text);
      setReplyingTo(replyTarget);
      const planEnded = error instanceof ApiError && error.status === 402;
      const reason = t(planEnded ? "subscription.chatPaidDesc" : "groupChatExtra.sendError");
      setSendError(reason);
      showToast.error(reason);
    } finally {
      setIsSending(false);
    }
  };

  const sendRef = useRef(handleSend);
  sendRef.current = handleSend;

  useEffect(() => {
    if (!onRegisterSend) return;
    onRegisterSend((text: string) => {
      void sendRef.current(text);
    });
  }, [onRegisterSend]);

  return {
    textareaRef,
    input,
    changeInput: handleInputChange,
    insertAtCursor,
    sending: isSending,
    sendError,
    send: handleSend,
    deliveredMessages,
    mentions: {
      active: mentionQuery !== null,
      suggestions: mentionSuggestions,
      select: handleSelectMention,
      start: () => {
        insertAtCursor("@");
        setMentionQuery("");
      },
      cancel: () => setMentionQuery(null),
    },
    replyingTo,
    replyTo: (message: GroupMessage) => {
      setReplyingTo(message);
      textareaRef.current?.focus();
    },
    cancelReply: () => setReplyingTo(null),
  };
}

export type ChatComposerState = ReturnType<typeof useChatComposer>;
