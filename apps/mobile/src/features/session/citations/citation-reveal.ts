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
}: {
  offset: number;
  inverted: boolean;
  frame: WindowBox;
  mark: WindowBox;
}): number | null => {
  const top = mark.top - frame.top;
  if (top >= COVERED_EDGE && top + mark.height <= frame.height - COVERED_EDGE) return null;
  const delta = top - frame.height * REVEAL_TOP_SHARE;
  return Math.max(0, inverted ? offset - delta : offset + delta);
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
