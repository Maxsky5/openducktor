import { type RefObject, useEffectEvent, useLayoutEffect, useRef } from "react";
import { MOTION_EASE_OUT, prefersReducedMotion } from "@/components/ui/motion";
import {
  TRANSCRIPT_REVEAL_MOTION,
  transcriptRevealDelayMs,
} from "@openducktor/frontend-core/sessions/transcript/transcript-reveal-motion";
import { readMountedRows } from "./agent-chat-window-shared";

const REVEAL_KEYFRAMES: Keyframe[] = [
  { opacity: 0, transform: `translateY(${TRANSCRIPT_REVEAL_MOTION.riseDistance}px)` },
  { opacity: 1, transform: "none" },
];

/** A part taller than this share of the view splits into its blocks, such as paragraphs. */
const SPLIT_SHARE = 0.3;
/** Parts stop splitting after this many, so a long screen stays light to reveal. */
const MAX_SPLIT_PARTS = 16;

/** The block children of a part, or none when it holds text or inline content. */
const readBlocks = (element: HTMLElement): HTMLElement[] => {
  for (const node of element.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) return [];
  }
  const blocks: HTMLElement[] = [];
  for (const child of element.children) {
    if (!(child instanceof HTMLElement)) return [];
    const display = getComputedStyle(child).display;
    if (display === "none") continue;
    if (display.startsWith("inline") || display === "contents") return [];
    blocks.push(child);
  }
  return blocks;
};

/** Adds the visible parts of `element` to `parts`, from the bottom up. */
const collectParts = (element: HTMLElement, view: DOMRect, parts: HTMLElement[]): void => {
  const box = element.getBoundingClientRect();
  if (box.height === 0 || box.bottom <= view.top || box.top >= view.bottom) return;
  if (parts.length < MAX_SPLIT_PARTS && box.height > view.height * SPLIT_SHARE) {
    const blocks = readBlocks(element);
    if (blocks.length > 0) {
      for (const block of blocks.toReversed()) collectParts(block, view, parts);
      return;
    }
  }
  parts.push(element);
};

/**
 * Reveals what a transcript shows once for each change of `revealedAt`, when its rows come after a
 * load of the session while the transcript is on screen: the visible parts fade in and rise one after the other, from the bottom up, so the latest
 * message comes first. A tall message reveals by its blocks, such as paragraphs, so it moves as
 * small rows do. The animations move only opacity and transform, so the compositor runs them.
 * Rows that the transcript has at once, and rows that mount later, show without motion. With
 * reduced motion, the rows show at once.
 */
export function useAgentChatTranscriptReveal({
  revealedAt,
  hasPendingFirstMessage = false,
  messagesContainerRef,
}: {
  revealedAt: number | null;
  /** The transcript already shows the first message of a session that starts. */
  hasPendingFirstMessage?: boolean;
  messagesContainerRef: RefObject<HTMLDivElement | null>;
}): void {
  const playedRef = useRef(revealedAt);
  // Runs when the transcript mounts, and when a hidden `<Activity>` shows it again, before the
  // reveal below. A load that ended while the transcript was hidden then counts as played, so a
  // return to a kept session shows its rows at once.
  const markShownRowsPlayed = useEffectEvent(() => {
    playedRef.current = revealedAt;
  });
  useLayoutEffect(() => {
    markShownRowsPlayed();
  }, []);
  useLayoutEffect(() => {
    if (playedRef.current === revealedAt) return;
    playedRef.current = revealedAt;
    const container = messagesContainerRef.current;
    if (!container || hasPendingFirstMessage || prefersReducedMotion()) return;
    const view = container.getBoundingClientRect();
    const rows = readMountedRows(container);
    // Read every box before the first animation starts, so the reads share one layout. From the
    // latest row up; the rows above the first row out of view are out of view too.
    const parts: HTMLElement[] = [];
    for (const row of rows.toReversed()) {
      if (row.getBoundingClientRect().bottom <= view.top) break;
      collectParts(row, view, parts);
    }
    parts.forEach((part, step) => {
      part.animate(REVEAL_KEYFRAMES, {
        duration: TRANSCRIPT_REVEAL_MOTION.durationMs,
        delay: transcriptRevealDelayMs(step),
        easing: MOTION_EASE_OUT,
        // A part that waits for its turn stays hidden.
        fill: "backwards",
      });
    });
  }, [hasPendingFirstMessage, messagesContainerRef, revealedAt]);
}
