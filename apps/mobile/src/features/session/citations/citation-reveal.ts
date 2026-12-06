/**
 * Brings an opened citation into view. The jump puts the source row at the top of the screen, but
 * the passage can be far down in a long reply or plan, and a plan can load its text later. The
 * marked block reports its view after it renders. Once the jump ends and the view is known, the
 * list scrolls so that the passage shows. This module has no React Native import, so tests run it
 * under Bun.
 */

/** The window top and height of a view, as `measureInWindow` gives them. */
export type WindowBox = { top: number; height: number };

/** The space above a revealed passage, as a part of the viewport height. */
const REVEAL_TOP_SHARE = 0.25;
/**
 * The band at the top and bottom of the list that a floating jump button covers: the 36-point
 * button, its inset, and a gap. A passage in that band does not count as shown.
 */
const COVERED_EDGE = 56;

/** The most scrolls that one reveal makes while the rows around the passage settle. */
const REVEAL_PASSES = 3;
/** FlashList holds back its offset correction for 200 ms after a programmatic scroll. */
const REVEAL_SETTLE_MS = 250;

/** Where a passage is when a reveal measures it: the scroll offset, the list frame, and the line. */
export type RevealPlace = {
  offset: number;
  inverted: boolean;
  frame: WindowBox;
  mark: WindowBox;
};

/**
 * The scroll offset that shows the passage, or null when it already shows whole and clear of the
 * jump buttons. The `latest` list is inverted, so its offset grows toward older rows, up the
 * screen.
 */
export const revealScrollOffset = ({
  offset,
  inverted,
  frame,
  mark,
}: RevealPlace): number | null => {
  const top = mark.top - frame.top;
  if (top >= COVERED_EDGE && top + mark.height <= frame.height - COVERED_EDGE) return null;
  const delta = top - frame.height * REVEAL_TOP_SHARE;
  return Math.max(0, inverted ? offset - delta : offset + delta);
};

/** A list that a reveal scrolls. */
export type RevealScroller = {
  /** Measures the place of the passage. It does nothing when the list does not show it now. */
  measure: (done: (place: RevealPlace) => void) => void;
  scrollToOffset: (offset: number) => void;
};

/** How a reveal waits: for the next frame, and for a time. Tests give their own. */
export type RevealTimers = {
  nextFrame: (run: () => void) => void;
  after: (ms: number, run: () => void) => void;
};

/**
 * Scrolls the list so that the line of the passage shows, from the next frame. Rows that come into
 * view settle their size, and the list corrects its offset for them, so the reveal measures the
 * line again after that and stops when the line shows.
 */
export const scrollToReveal = (scroller: RevealScroller, timers: RevealTimers): void => {
  const pass = (count: number): void =>
    scroller.measure((place) => {
      const offset = revealScrollOffset(place);
      if (offset === null) return;
      scroller.scrollToOffset(offset);
      if (count < REVEAL_PASSES) timers.after(REVEAL_SETTLE_MS, () => pass(count + 1));
    });
  timers.nextFrame(() => pass(1));
};

/** One pending reveal at a time: a new citation drops the reveal of the last one. */
export type CitationReveal<Mark> = {
  /** Starts the reveal of a new citation. `reveal` runs after `jump` ends and the mark reports. */
  start: (jump: Promise<void>, reveal: (mark: Mark) => void) => void;
  /** The marked passage reports its place. Reports without a pending reveal do nothing. */
  report: (mark: Mark) => void;
};

/** A reveal that waits for its jump and for the report of its mark. */
type PendingReveal<Mark> = {
  jumped: boolean;
  reported: { mark: Mark } | null;
  reveal: (mark: Mark) => void;
};

export const createCitationReveal = <Mark>(): CitationReveal<Mark> => {
  let pending: PendingReveal<Mark> | null = null;
  const run = (): void => {
    if (!pending?.jumped || pending.reported === null) return;
    const { reported, reveal } = pending;
    pending = null;
    reveal(reported.mark);
  };
  return {
    start(jump, reveal) {
      const current: PendingReveal<Mark> = { jumped: false, reported: null, reveal };
      pending = current;
      void jump.then(() => {
        if (pending !== current) return;
        current.jumped = true;
        run();
      });
    },
    report(mark) {
      if (pending === null || pending.reported !== null) return;
      pending.reported = { mark };
      run();
    },
  };
};
