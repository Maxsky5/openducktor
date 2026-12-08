// See @openducktor/frontend-core/lib/step-track-outline for the AICSS MIT notice.
import {
  labelCenter as outlineLabelCenter,
  shellPath as outlineShellPath,
} from "@openducktor/frontend-core/lib/step-track-outline";

/** The height of the track pill. */
export const TRACK_HEIGHT = 28;
/** The corner radius of the track and distance from each end to the first/last stop. */
const TRACK_RADIUS = TRACK_HEIGHT / 2;
/** The space above the track where the label shoulder grows out of its top edge. */
export const BUMP_HEIGHT = 20;
const REST_WIDTH = 24;
const DRAG_WIDTH = 30;
/** The height of the thumb pill. */
export const THUMB_HEIGHT = 24;
/** The inset between the thumb and the track edge. */
export const EDGE_PAD = (TRACK_HEIGHT - THUMB_HEIGHT) / 2;
/** The horizontal length of one label shoulder. */
const SHOULDER = 20;
/** The horizontal padding from each label edge to the foot of its shoulder. */
const TEXT_SIDE = 22;
const SHORTEST_TICK = 4.5;
const TALLEST_TICK = 9;

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** The x coordinate of a position on the track (`value` is in `0..count-1`). */
export const centerFor = (value: number, count: number, track: number): number => {
  if (count <= 1 || track <= TRACK_RADIUS * 2) {
    return track / 2;
  }
  return TRACK_RADIUS + (value / (count - 1)) * (track - TRACK_RADIUS * 2);
};

/** The fractional stop index under horizontal coordinate `x`, in `0..count-1`. */
export const valueAt = (x: number, count: number, track: number): number => {
  if (count <= 1) {
    return 0;
  }
  const usable = track - TRACK_RADIUS * 2;
  if (usable <= 0) {
    return 0;
  }
  const t = (x - TRACK_RADIUS) / usable;
  return clamp(t * (count - 1), 0, count - 1);
};

/** The tick height of a stop: ticks grow progressively from first to last stop. */
export const tickHeight = (index: number, count: number): number =>
  SHORTEST_TICK + ((TALLEST_TICK - SHORTEST_TICK) * index) / Math.max(1, count - 1);

/** The width of the flat top of the shoulder bump for a given label width. */
export const plateauFor = (textWidth: number): number =>
  Math.max(14, textWidth + TEXT_SIDE * 2 - SHOULDER * 2);

const OUTLINE_DIMENSIONS = {
  radius: TRACK_RADIUS,
  bumpHeight: BUMP_HEIGHT,
  shoulderWidth: SHOULDER,
  capReach: 32,
};

const clampPlateau = (plateau: number, track: number): number =>
  Math.min(plateau, Math.max(8, track - SHOULDER * 2));

export const labelCenter = (cx: number, plateau: number, track: number): number =>
  outlineLabelCenter(cx, clampPlateau(plateau, track), track, OUTLINE_DIMENSIONS);

export const shellPath = (cx: number, open: number, plateau: number, track: number): string => {
  const safeTrack = Math.max(TRACK_HEIGHT, track);
  return outlineShellPath(
    cx,
    open,
    clampPlateau(plateau, safeTrack),
    safeTrack,
    OUTLINE_DIMENSIONS,
  );
};

export type ThumbBounds = { left: number; right: number };

/** The left and right x of the thumb over a track x. It widens smoothly while the bump opens. */
export const thumbBounds = (cx: number, open: number, track: number): ThumbBounds => {
  const safeTrack = Math.max(TRACK_HEIGHT, track);
  const width = REST_WIDTH + (DRAG_WIDTH - REST_WIDTH) * open;
  let left = cx - width / 2;
  if (left < EDGE_PAD) {
    left = EDGE_PAD;
  }
  if (left + width > safeTrack - EDGE_PAD) {
    left = safeTrack - EDGE_PAD - width;
  }
  return { left, right: left + width };
};

/** The stop nearest to `index` that is not disabled, or null when none can be chosen. */
export const nearestEnabled = (index: number, disabled: readonly boolean[]): number | null => {
  for (let distance = 0; distance < disabled.length; distance += 1) {
    const below = index - distance;
    if (below >= 0 && !disabled[below]) {
      return below;
    }
    const above = index + distance;
    if (above < disabled.length && !disabled[above]) {
      return above;
    }
  }
  return null;
};

/** The next enabled stop in `direction` from `fromIndex`, or null when none exists. */
export const findNextEnabled = (
  fromIndex: number,
  direction: 1 | -1,
  disabled: readonly boolean[],
): number | null => {
  for (
    let index = fromIndex + direction;
    index >= 0 && index < disabled.length;
    index += direction
  ) {
    if (!disabled[index]) {
      return index;
    }
  }
  return null;
};
