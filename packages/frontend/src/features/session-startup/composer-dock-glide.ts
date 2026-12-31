import { type RefObject, useLayoutEffect, useRef } from "react";
import { focusEditorEnd } from "@/components/features/agents/agent-chat/agent-chat-composer-selection";
import { prefersReducedMotion } from "@/components/ui/motion";
import { moveAnimation } from "@/lib/move-animation";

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
  composerRef: RefObject<HTMLElement | null> | undefined,
): void {
  useLayoutEffect(() => {
    const node = composerRef?.current;
    if (node && runningGlide?.sessionId === sessionId) moveAnimation(runningGlide.animation, node);
    runningGlide = null;
    const editor = node?.querySelector<HTMLElement>("[data-composer-editor]");
    if (editor && focusedDraftId === sessionId) focusEditorEnd(editor);
    focusedDraftId = null;
  }, [composerRef, sessionId]);
}
