export const ACTION_WIDTH = 84;
const SWIPE_VELOCITY = 500;

/** A quick flick or a drag past halfway reveals the action. A reverse flick closes it. */
export function swipeTarget(
  offset: number,
  velocity: number,
  canSwipeLeft: boolean,
  canSwipeRight: boolean,
): number {
  "worklet";
  const direction = Math.sign(offset);
  const available = direction < 0 ? canSwipeLeft : canSwipeRight;
  if (!available) return 0;
  const speed = direction * velocity;
  const pastHalf = Math.abs(offset) > ACTION_WIDTH / 2;
  const opens = pastHalf ? speed > -SWIPE_VELOCITY : speed > SWIPE_VELOCITY;
  return opens ? direction * ACTION_WIDTH : 0;
}
