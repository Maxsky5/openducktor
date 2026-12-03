/**
 * The motion of the rows that a transcript shows after a wait. Desktop, web, and mobile use the
 * same timing with the ease-out curve of their platform. It moves only opacity and transform, so
 * the compositor runs it off the main thread.
 */
export const TRANSCRIPT_REVEAL_MOTION = Object.freeze({
  /** The fade and rise of one row. Short, so the rows are soon readable. */
  durationMs: 240,
  /** The delay between two rows, from the latest row up, as the rows of a chat come. */
  staggerMs: 25,
  /** Rows after this many start together, so a screen of small rows does not reveal slowly. */
  staggeredRows: 8,
  /** The distance from which a row rises to its place, in pixels or points. */
  riseDistance: 6,
});

/** The delay of the row at `step`, where step 0 is the latest visible row. */
export const transcriptRevealDelayMs = (step: number): number =>
  Math.min(step, TRANSCRIPT_REVEAL_MOTION.staggeredRows) * TRANSCRIPT_REVEAL_MOTION.staggerMs;

/** The time from the reveal until the last row is in place. */
export const TRANSCRIPT_REVEAL_WINDOW_MS =
  TRANSCRIPT_REVEAL_MOTION.durationMs +
  transcriptRevealDelayMs(TRANSCRIPT_REVEAL_MOTION.staggeredRows);
