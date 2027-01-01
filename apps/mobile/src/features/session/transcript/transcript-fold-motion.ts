import { sameItems } from "@openducktor/frontend-core/lib/same-items";
import { createContext, use } from "react";

/** How long the cells move after a row grows or shrinks. */
export const FOLD_MOTION_MS = 280;
/** A motion ends some frames later, because the cells start after its commit is on the screen. */
const FOLD_MOTION_END_MS = FOLD_MOTION_MS + 80;

/**
 * The motion of the cells of a transcript list after a row grows or shrinks. The list takes its
 * new layout at once, in one frame, with the scroll correction that keeps its anchor row in place.
 * In that same commit, the cells that moved start back at their old place, and then glide to their
 * new one (see `useGlideStyle`). This is the FLIP technique. Motions that overlap add up.
 */
export type FoldMotion = {
  /** Grows with each motion, so a cell knows the motions that it did not start yet. */
  readonly id: number;
  /** The list index of the row that grew or shrank. */
  readonly pivot: number;
  /** The list key of that row. A row that comes during the motion changes its index. */
  readonly pivotKey: string | null;
  /** True when the rows under the pivot on screen have lower indices: the list is inverted. */
  readonly inverted: boolean;
  /** The distance of the rows under the pivot on screen from their new place, in points. */
  readonly belowOffset: number;
  /** The distance of the pivot and the rows over it on screen from their new place, in points. */
  readonly pivotOffset: number;
};

/**
 * The start offsets of a resize, from the anchor rule of the list. A list that is not inverted,
 * and an inverted list whose latest row is out of view, keep the pivot and the rows over it in
 * place, so the rows under it move. An inverted list whose latest row is in view keeps that row in
 * place, so the pivot and the rows over it move. `delta` is the new height of the pivot minus its
 * old height. The moving rows start where they were: down is positive.
 */
export const foldMotion = ({
  pivot,
  pivotKey,
  inverted,
  latestRowInView,
  delta,
}: {
  pivot: number;
  pivotKey: string | null;
  inverted: boolean;
  latestRowInView: boolean;
  delta: number;
}): Omit<FoldMotion, "id"> => {
  const pivotStays = !inverted || !latestRowInView;
  return {
    pivot,
    pivotKey,
    inverted,
    belowOffset: pivotStays ? -delta : 0,
    pivotOffset: pivotStays ? 0 : delta,
  };
};

const followPivot = (
  motion: FoldMotion,
  items: readonly { readonly key: string }[],
): FoldMotion | null => {
  if (items[motion.pivot]?.key === motion.pivotKey) return motion;
  const pivot = items.findIndex((item) => item.key === motion.pivotKey);
  return pivot === -1 ? null : { ...motion, pivot };
};

/**
 * The motions with the indices that their pivots have in `items` now, without the motions whose
 * pivot is gone. Returns `motions` when no index changed: every cell reads the result, and streamed
 * text gives new items many times a second.
 */
export const followPivots = (
  motions: readonly FoldMotion[],
  items: readonly { readonly key: string }[],
): readonly FoldMotion[] => {
  const followed = motions.flatMap((motion) => followPivot(motion, items) ?? []);
  return sameItems(followed, motions) ? motions : followed;
};

/** Whether the cell at `index` is under the pivot on the screen. */
export const isBelowPivot = (motion: FoldMotion, index: number): boolean =>
  motion.inverted ? index < motion.pivot : index > motion.pivot;

/** The layout offset of a cell, and the last motion that it has in that offset. */
export type CellShift = {
  readonly motionId: number;
  /** Null for a cell that never moved. Its content then needs no native translation. */
  readonly top: number | null;
};

/** A cell that mounts during a motion shows at its place. */
export const initialCellShift = (motions: readonly FoldMotion[]): CellShift => ({
  motionId: motions.at(-1)?.id ?? 0,
  top: null,
});

/** Adds the motions that the cell at `index` did not start yet. Returns `shift` without one. */
export const shiftCell = (
  shift: CellShift,
  motions: readonly FoldMotion[],
  index: number,
): CellShift => {
  const motionId = motions.at(-1)?.id ?? 0;
  if (motionId <= shift.motionId) return shift;
  let offset = 0;
  for (const motion of motions) {
    if (motion.id <= shift.motionId) continue;
    offset += isBelowPivot(motion, index) ? motion.belowOffset : motion.pivotOffset;
  }
  return { motionId, top: offset === 0 ? shift.top : (shift.top ?? 0) + offset };
};

/** Sets the motions that the cells of a list read, as a React state setter does. */
type SetFoldMotions = (update: (current: readonly FoldMotion[]) => readonly FoldMotion[]) => void;

/** Starts a motion, which ends by itself. */
type StartFoldMotion = (motion: Omit<FoldMotion, "id">) => void;

/**
 * Makes the function that starts the motions of one list. The motions are React state of the list,
 * so a motion renders in the same batch as the new layout that the list commits for the resize.
 */
export const createFoldMotionStarter = (setMotions: SetFoldMotions): StartFoldMotion => {
  let lastId = 0;
  return (motion) => {
    lastId += 1;
    const started = { ...motion, id: lastId };
    setMotions((current) => [...current, started]);
    setTimeout(
      () => setMotions((current) => current.filter((running) => running !== started)),
      FOLD_MOTION_END_MS,
    );
  };
};

/** The list that a row is in: how it moves, whether it is inverted, and its visible rows. */
export type FoldMotionList = {
  startMotion: StartFoldMotion;
  inverted: boolean;
  /** The list key of the row at `index`. */
  keyAt: (index: number) => string | null;
  /** The lowest index of the rows in view. */
  firstVisibleIndex: () => number;
  /**
   * Gives the list the new height of the row at `index` before the row renders it, so the row,
   * the rows that the list moves, and its scroll correction mount in one commit.
   */
  resizeRow: (index: number, delta: number) => void;
};

const FoldMotionListContext = createContext<FoldMotionList | null>(null);

export const FoldMotionListProvider = FoldMotionListContext;

/** The list of the row, or null outside a transcript list. */
export const useFoldMotionList = (): FoldMotionList | null => use(FoldMotionListContext);

/** The motions of the list that run. Only the cells read them, so a motion renders only the cells. */
const FoldMotionsContext = createContext<readonly FoldMotion[]>([]);

export const FoldMotionsProvider = FoldMotionsContext;

export const useFoldMotions = (): readonly FoldMotion[] => use(FoldMotionsContext);

/**
 * The list index of the cell that a row renders in. The cell keeps it current, and a row reads it
 * only when it resizes, so a change of the index renders no row again.
 */
export type CellIndex = { readonly current: number };

const CellIndexContext = createContext<CellIndex | null>(null);

export const CellIndexProvider = CellIndexContext;

export const useCellIndex = (): CellIndex | null => use(CellIndexContext);
