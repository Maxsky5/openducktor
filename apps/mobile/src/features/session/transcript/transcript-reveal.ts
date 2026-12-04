import {
  TRANSCRIPT_REVEAL_MOTION,
  TRANSCRIPT_REVEAL_WINDOW_MS,
  transcriptRevealDelayMs,
} from "@openducktor/frontend-core/sessions/transcript/transcript-reveal-motion";
import { createContext, use, useState } from "react";
import type { ViewStyle } from "react-native";
import type { CSSStyle } from "react-native-reanimated";
import { motion } from "@/theme/tokens";

/**
 * The time when the rows of a transcript came after a wait, or null. A cell reads it once, when it
 * mounts, so a change of it renders no cell again.
 */
export const TranscriptRevealContext = createContext<number | null>(null);

/**
 * The reveal step of the cell at `index` of the latest list, from the latest row up. The list
 * starts with its bottom edge cell, so its latest row is the second cell.
 */
const revealStep = (index: number): number =>
  Math.min(Math.max(0, index - 1), TRANSCRIPT_REVEAL_MOTION.staggeredRows);

// The cells of the inverted list and the list itself are both flipped, so a row that starts
// lower on the screen starts at a positive offset, as in a list that is not inverted.
const REVEAL_STYLES: readonly CSSStyle<ViewStyle>[] = Array.from(
  { length: TRANSCRIPT_REVEAL_MOTION.staggeredRows + 1 },
  (_, step) => ({
    animationName: {
      from: { opacity: 0, transform: [{ translateY: TRANSCRIPT_REVEAL_MOTION.riseDistance }] },
      to: { opacity: 1, transform: [{ translateY: 0 }] },
    },
    animationDuration: TRANSCRIPT_REVEAL_MOTION.durationMs,
    animationDelay: transcriptRevealDelayMs(step),
    animationTimingFunction: motion.easeOut,
    // A row that waits for its turn stays hidden.
    animationFillMode: "backwards",
  }),
);

/**
 * The motion of a cell that mounts during the reveal of its transcript: it fades in and rises
 * after the cells below it. With reduced motion, or after the reveal, the cell shows at once. The
 * cell keeps the style of its mount: its animation runs once, and a cell that the list moves does
 * not run it again.
 */
export const useCellReveal = (
  index: number,
  reducedMotion: boolean,
): CSSStyle<ViewStyle> | null => {
  const revealedAt = use(TranscriptRevealContext);
  const [style] = useState(() =>
    revealedAt !== null && !reducedMotion && Date.now() - revealedAt < TRANSCRIPT_REVEAL_WINDOW_MS
      ? (REVEAL_STYLES[revealStep(index)] ?? null)
      : null,
  );
  return style;
};
