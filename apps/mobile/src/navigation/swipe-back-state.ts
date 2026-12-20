/**
 * Pure state and timing helpers for Android swipe-back transitions. Kept separate from React Native
 * imports so unit tests can verify settle math and revealed-route updates directly.
 */

const MIN_DISMISS_MS = 50;
const MAX_DISMISS_MS = 160;
const DISTANCE_WEIGHT_MS = 140;
const DISTANCE_BASE_MS = 40;
const VELOCITY_EASE_FACTOR = 1.35;
const OFFSCREEN_EPSILON_PX = 2;
/**
 * How far ahead of the end of an attached swipe-back to dispatch the JS pop. `StackActions.pop()`
 * takes ~85-100 ms on JS before mounting on Android, so starting it 75 ms before the slide finishes
 * lets the pop commit right as the top screen clears the edge instead of stalling afterward.
 */
export const ATTACHED_POP_LEAD_MS = 75;

/**
 * Duration in milliseconds for a committed swipe-back to glide off the right edge with an
 * ease-out cubic curve. Matches fast flick velocity without the long asymptotic tail of a
 * critically damped spring.
 */
export function swipeDismissDurationMs(x: number, width: number, velocityX: number): number {
  "worklet";
  const remaining = Math.max(0, width - x);
  if (remaining <= OFFSCREEN_EPSILON_PX) return 0;
  const distanceMs = (remaining / Math.max(1, width)) * DISTANCE_WEIGHT_MS + DISTANCE_BASE_MS;
  const velocityMs =
    velocityX > 0 ? (remaining / velocityX) * 1000 * VELOCITY_EASE_FACTOR : MAX_DISMISS_MS;
  return Math.round(
    Math.min(MAX_DISMISS_MS, Math.max(MIN_DISMISS_MS, Math.min(distanceMs, velocityMs))),
  );
}

/**
 * Horizontal translation at which an attached swipe-back has `ATTACHED_POP_LEAD_MS` remaining on
 * its `Easing.out(Easing.cubic)` glide (`f(t) = 1 - (1 - t)^3`).
 */
export function swipeDismissTriggerX(x: number, width: number, durationMs: number): number {
  "worklet";
  const remaining = Math.max(0, width - x);
  if (remaining <= 0 || durationMs <= ATTACHED_POP_LEAD_MS) return x;
  const leadRatio = ATTACHED_POP_LEAD_MS / durationMs;
  const progress = 1 - leadRatio * leadRatio * leadRatio;
  return x + remaining * progress;
}

let revealedRouteKey: string | null = null;
const listeners = new Set<() => void>();

/**
 * Publishes the route key of the screen currently revealed behind an attached swipe-back so its
 * live visual indicators (`BorderRay`, spinners, status dots) run while the user drags instead of
 * staying frozen until the route regains navigation focus.
 */
export function setSwipeRevealedRouteKey(next: string | null): void {
  if (next === revealedRouteKey) return;
  revealedRouteKey = next;
  for (const listener of listeners) listener();
}

export function clearSwipeRevealedRouteKey(expectedKey: string): void {
  if (revealedRouteKey !== expectedKey) return;
  revealedRouteKey = null;
  for (const listener of listeners) listener();
}

export function getSwipeRevealedRouteKey(): string | null {
  return revealedRouteKey;
}

export function subscribeSwipeRevealedRoute(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
