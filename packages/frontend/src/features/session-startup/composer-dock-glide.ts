import { type RefObject, useLayoutEffect, useRef } from "react";
import type { AgentChatComposerHandle } from "@/components/features/agents/agent-chat/agent-chat-composer";
import { prefersReducedMotion } from "@/components/ui/motion";

const GLIDE_MS = 240;
const GLIDE_EASING = "cubic-bezier(0.23, 1, 0.32, 1)";

/** The last glide. The session view replaces the draft view while it runs, and continues it. */
let runningGlide: { sessionId: string; animation: Animation } | null = null;

/** The draft whose composer had the focus when its session view replaced it. */
let focusedDraftId: string | null = null;

/**
 * Glides the composer from the center of the draft to the bottom dock when the draft is sent. The
 * composer grows from its centered width to the full width meanwhile.
 */
export function useComposerDockGlide(
  sessionId: string,
  isDocked: boolean,
): RefObject<HTMLDivElement | null> {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const previousRect = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    const node = dockRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const previous = previousRect.current;
    previousRect.current = isDocked ? null : rect;
    if (!isDocked || previous === null || prefersReducedMotion()) return;
    const deltaY = previous.top - rect.top;
    if (Math.abs(deltaY) <= 4) return;
    const insetX = Math.max(0, (rect.width - previous.width) / 2);
    const animation = node.animate(
      [
        { transform: `translateY(${deltaY}px)`, marginInline: `${insetX}px` },
        { transform: "none", marginInline: "0px" },
      ],
      { duration: GLIDE_MS, easing: GLIDE_EASING },
    );
    runningGlide = { sessionId, animation };
  }, [isDocked, sessionId]);
  useLayoutEffect(() => {
    const node = dockRef.current;
    return () => {
      if (node?.contains(document.activeElement)) focusedDraftId = sessionId;
    };
  }, [sessionId]);
  return dockRef;
}

/**
 * Continues the glide and the focus of the draft in the composer of its session, so the user can
 * type during the change.
 */
export function useContinuedDraftComposer(
  sessionId: string,
  composerRef: RefObject<AgentChatComposerHandle | null>,
): void {
  useLayoutEffect(() => {
    const composer = composerRef.current;
    if (runningGlide?.sessionId === sessionId) composer?.continueMotion(runningGlide.animation);
    runningGlide = null;
    if (focusedDraftId === sessionId) composer?.focus();
    focusedDraftId = null;
  }, [composerRef, sessionId]);
}
