import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { ENTRY_KEYFRAMES, ENTRY_TIMING } from "./agent-chat-transcript-slide-controller";
import { continuePendingMessageEntry } from "./pending-message-entry";
import { prefersReducedMotion } from "@/components/ui/motion";

/**
 * Brings the first message of a new session in like any new row, when the chat already shows. A
 * chat that opens with the message, as after its draft view, continues the motion of that view. The
 * message glides when content comes in above it, such as the system prompt of the session, and the
 * message that the runtime reports continues from the pending one.
 */
export function usePendingMessageGlide({
  pendingMessage,
  userRowKey,
  turnsRef,
}: {
  /** The first message that the runtime did not report yet, or null. */
  pendingMessage: AgentChatComposerDraft | null;
  /** The first user message of the transcript, or null before the runtime reports it. */
  userRowKey: string | null;
  turnsRef: RefObject<HTMLElement | null>;
}): RefObject<HTMLDivElement | null> {
  const pendingRef = useRef<HTMLDivElement | null>(null);
  const shownTopRef = useRef<number | null>(null);
  const showsWithoutMessageRef = useRef(false);
  useLayoutEffect(() => {
    const previousTop = shownTopRef.current;
    const isPending = pendingMessage !== null;
    const isNew = isPending && showsWithoutMessageRef.current;
    showsWithoutMessageRef.current = !isPending;
    if (!isPending && previousTop === null) return;
    const node = isPending
      ? pendingRef.current
      : userRowKey &&
        turnsRef.current?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(userRowKey)}"]`);
    // The layout position leaves out a glide that still runs.
    const top = node ? node.offsetTop : null;
    shownTopRef.current = isPending ? top : null;
    if (!node || top === null || prefersReducedMotion()) return;
    if (isNew) node.animate(ENTRY_KEYFRAMES, ENTRY_TIMING);
    if (previousTop === null) {
      if (pendingMessage && !isNew) continuePendingMessageEntry(pendingMessage, node);
      return;
    }
    const deltaY = previousTop - top;
    if (Math.abs(deltaY) <= 1) return;
    node.animate([{ transform: `translateY(${deltaY}px)` }, { transform: "none" }], ENTRY_TIMING);
  });
  return pendingRef;
}
