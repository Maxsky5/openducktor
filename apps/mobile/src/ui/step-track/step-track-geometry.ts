// See @openducktor/frontend-core/lib/step-track-outline for the AICSS MIT notice.
import {
  labelCenter as outlineLabelCenter,
  shellPath as outlineShellPath,
} from "@openducktor/frontend-core/lib/step-track-outline";

/** The height of the track. */
export const TRACK_HEIGHT = 32;
/** The corner of the track and the distance from each end to the first and last stop. */
export const TRACK_RADIUS = TRACK_HEIGHT / 2;
/** The space above the track where the label grows out of its top edge. */
export const BUMP_HEIGHT = 20;
const REST_WIDTH = 27.2;
const DRAG_WIDTH = 33.6;
/** The height of the thumb. */
export const THUMB_HEIGHT = 27.2;
/** The space between the thumb and the track edge. */
export const EDGE_PAD = (TRACK_HEIGHT - THUMB_HEIGHT) / 2;
/** The horizontal length of one label shoulder. */
const SHOULDER = 23.572;
/** The space from each label edge to the foot of its shoulder. */
const TEXT_SIDE = 20;
const SHORTEST_TICK = 4.8;
const TALLEST_TICK = 9.6;

const clamp = (value: number, min: number, max: number): number => {
  "worklet";
  return Math.min(max, Math.max(min, value));
};

/** The x of a position on the track. `value` goes from 0 to `count - 1`. */
export const centerFor = (value: number, count: number, track: number): number => {
  "worklet";
  return TRACK_RADIUS + (value / (count - 1)) * (track - TRACK_RADIUS * 2);
};

/** The position on the track under an x, from 0 to `count - 1`. */
export const valueAt = (x: number, count: number, track: number): number => {
  "worklet";
  const t = (x - TRACK_RADIUS) / (track - TRACK_RADIUS * 2);
  return clamp(t * (count - 1), 0, count - 1);
};

/** The tick height of a stop: the ticks grow from the first stop to the last. */
export const tickHeight = (index: number, count: number): number =>
  SHORTEST_TICK + ((TALLEST_TICK - SHORTEST_TICK) * index) / Math.max(1, count - 1);

/** The width of the flat top of the label for a label width. */
export const plateauFor = (textWidth: number): number => {
  "worklet";
  return Math.max(8, textWidth + TEXT_SIDE * 2 - SHOULDER * 2);
};

const OUTLINE_DIMENSIONS = {
  radius: TRACK_RADIUS,
  bumpHeight: BUMP_HEIGHT,
  shoulderWidth: SHOULDER,
  capReach: 36,
};

export const labelCenter = (cx: number, plateau: number, track: number): number => {
  "worklet";
  return outlineLabelCenter(cx, plateau, track, OUTLINE_DIMENSIONS);
};

export const shellPath = (cx: number, open: number, plateau: number, track: number): string => {
  "worklet";
  return outlineShellPath(cx, open, plateau, track, OUTLINE_DIMENSIONS);
};

/** The left and right x of the thumb over a track x. It grows while the label is open. */
export const thumbBounds = (cx: number, open: number, track: number) => {
  "worklet";
  const width = REST_WIDTH + (DRAG_WIDTH - REST_WIDTH) * open;
  let left = cx - width / 2;
  if (left < EDGE_PAD) left = EDGE_PAD;
  if (left + width > track - EDGE_PAD) left = track - EDGE_PAD - width;
  return { left, right: left + width };
};

/** The stop nearest to `index` that the user can choose, or null when none can be chosen. */
export const nearestEnabled = (index: number, disabled: readonly boolean[]): number | null => {
  "worklet";
  for (let distance = 0; distance < disabled.length; distance += 1) {
    const below = index - distance;
    if (below >= 0 && !disabled[below]) return below;
    const above = index + distance;
    if (above < disabled.length && !disabled[above]) return above;
  }
  return null;
};
