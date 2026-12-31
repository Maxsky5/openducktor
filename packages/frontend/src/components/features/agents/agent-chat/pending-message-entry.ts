import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "@/components/ui/motion";
import { moveAnimation } from "@/lib/move-animation";
import { ENTRY_KEYFRAMES, ENTRY_TIMING } from "./agent-chat-transcript-slide-controller";

/** The entry motion of each first message, by its draft. The view of the draft can close meanwhile. */
const entries = new WeakMap<AgentChatComposerDraft, Animation>();

/** Brings in the first message that a draft view shows, like any new row. */
export function usePendingMessageEntry(
  composer: AgentChatComposerDraft | null,
): RefObject<HTMLDivElement | null> {
  const messageRef = useRef<HTMLDivElement | null>(null);
  const entryRef = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    if (!composer) {
      entryRef.current = null;
      return;
    }
    // The start gives a new draft object when it has the files of the message.
    if (!entryRef.current && !prefersReducedMotion())
      entryRef.current = messageRef.current?.animate(ENTRY_KEYFRAMES, ENTRY_TIMING) ?? null;
    if (entryRef.current) entries.set(composer, entryRef.current);
  }, [composer]);
  return messageRef;
}

/** Continues the entry of a first message in the chat that takes the place of its draft view. */
export const continuePendingMessageEntry = (
  composer: AgentChatComposerDraft,
  node: HTMLElement,
): void => {
  const entry = entries.get(composer);
  if (entry) moveAnimation(entry, node);
};
