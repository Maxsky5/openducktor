/** The height of the track pill. */
export const TRACK_HEIGHT = 28;
/** The corner radius of the track and distance from each end to the first/last stop. */
const TRACK_RADIUS = TRACK_HEIGHT / 2;
const REST_WIDTH = 24;
const DRAG_WIDTH = 30;
/** The height of the thumb pill. */
export const THUMB_HEIGHT = 24;
/** The inset between the thumb and the track edge. */
export const EDGE_PAD = (TRACK_HEIGHT - THUMB_HEIGHT) / 2;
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

/** Center the end labels under the thumb and leave a gap between adjacent labels. */
export const layoutTrack = (available: number, labels: readonly number[]) => {
  const edge = (width: number) => Math.max(0, (width - TRACK_HEIGHT) / 2);
  const left = edge(labels[0] ?? 0);
  const right = edge(labels.at(-1) ?? 0);
  const width = Math.max(TRACK_HEIGHT, available - left - right);
  const spacing = (width - TRACK_HEIGHT) / Math.max(1, labels.length - 1);
  const stagger = labels.some((label, i) => i > 0 && (labels[i - 1]! + label) / 2 + 4 > spacing);
  return { left, right, width, stagger };
};

export type ThumbBounds = { left: number; right: number };

/** The left and right x of the thumb over a track x. It widens smoothly during a drag. */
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
