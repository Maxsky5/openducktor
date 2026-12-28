import {
  HTML_PREVIEW_MAX_CONTENT_HEIGHT,
  HTML_PREVIEW_MIN_CONTENT_HEIGHT,
} from "@openducktor/contracts";
import { type ScheduleTask, scheduleTask } from "../lib/scheduling";

export type HtmlPreviewHeightGovernorOptions = {
  maxHeight?: number;
  maxChangesPerWindow?: number;
  now?: () => number;
  /** Called once the rate-limit window clears if a burst rejected a newer settled height. */
  onDeferredHeight?: (height: number) => void;
  /** Schedules a deferred flush callback; defaults to `setTimeout` / `clearTimeout`. */
  schedule?: ScheduleTask;
};

export type HtmlPreviewHeightGovernor = {
  /** Returns the next clamped height to apply, or `null` when ignored, deferred, or growth-frozen. */
  accept(rawHeight: number): number | null;
  /** Resets governor state and cancels any pending deferred flush for a new preview document. */
  reset(initialHeight?: number | null): void;
  /** Cancels any pending deferred flush when the viewer unmounts. */
  dispose(): void;
};

const DEFAULT_MAX_CHANGES_PER_WINDOW = 60;
const WINDOW_MS = 1_000;
const REPEAT_GROWTH_LIMIT = 10;
const REPEAT_GROWTH_DURATION_MS = 1_000;
const REPEAT_STEP_MAX_PX = 64;
const REPEAT_GAP_MAX_MS = 500;
const REPEAT_TOLERANCE_PX = 1;
const FREEZE_RECOVERY_QUIET_MS = 1_000;

/**
 * Runtime height governor for auto-sizing HTML preview frames.
 *
 * Clamps reported heights, rate-limits extreme resize bursts without permanently locking the frame,
 * and temporarily freezes upward growth only if a page sustains a repeating incremental growth loop
 * (for example via JS or CSS viewport-height quirks). Finite expand animations finish cleanly,
 * shrinkage stays permitted while frozen, and the breaker recovers after a quiet pause.
 */
export const createHtmlPreviewHeightGovernor = (
  options: HtmlPreviewHeightGovernorOptions = {},
): HtmlPreviewHeightGovernor => {
  const maxHeight = options.maxHeight ?? HTML_PREVIEW_MAX_CONTENT_HEIGHT;
  const maxChangesPerWindow = options.maxChangesPerWindow ?? DEFAULT_MAX_CHANGES_PER_WINDOW;
  const now = options.now ?? Date.now;
  const onDeferredHeight = options.onDeferredHeight;
  const schedule = options.schedule ?? scheduleTask;

  let currentHeight: number | null = null;
  let growthFrozen = false;
  let lastGrowthActivityAt = 0;
  let recentChangeTimes: number[] = [];
  let lastGrowthStep: number | null = null;
  let lastGrowthAt = 0;
  let repeatGrowthStartAt = 0;
  let repeatGrowthCount = 0;
  let pendingRawHeight: number | null = null;
  let cancelDeferredFlush: (() => void) | null = null;

  const clearPendingFlush = (): void => {
    pendingRawHeight = null;
    if (cancelDeferredFlush !== null) {
      cancelDeferredFlush();
      cancelDeferredFlush = null;
    }
  };

  const clamp = (height: number): number =>
    Math.max(HTML_PREVIEW_MIN_CONTENT_HEIGHT, Math.min(maxHeight, Math.ceil(height)));

  const accept = (rawHeight: number): number | null => {
    if (!Number.isFinite(rawHeight) || rawHeight <= 0) {
      return null;
    }
    const nextHeight = clamp(rawHeight);
    if (currentHeight !== null && nextHeight === currentHeight) {
      clearPendingFlush();
      return null;
    }
    const timestamp = now();
    const isGrowing = currentHeight !== null && nextHeight > currentHeight;

    if (growthFrozen && isGrowing) {
      if (timestamp - lastGrowthActivityAt < FREEZE_RECOVERY_QUIET_MS) {
        lastGrowthActivityAt = timestamp;
        return null;
      }
      // The page stopped trying to grow for the full quiet window, so allow settled updates.
      growthFrozen = false;
      repeatGrowthCount = 0;
      lastGrowthStep = null;
    }

    recentChangeTimes = recentChangeTimes.filter((time) => timestamp - time < WINDOW_MS);
    if (recentChangeTimes.length >= maxChangesPerWindow) {
      if (onDeferredHeight) {
        pendingRawHeight = nextHeight;
        if (cancelDeferredFlush === null) {
          const oldest = recentChangeTimes[0] ?? timestamp;
          const delayMs = Math.max(1, WINDOW_MS - (timestamp - oldest));
          cancelDeferredFlush = schedule(() => {
            cancelDeferredFlush = null;
            const deferred = pendingRawHeight;
            pendingRawHeight = null;
            if (deferred === null) return;
            const applied = accept(deferred);
            if (applied !== null) {
              onDeferredHeight(applied);
            }
          }, delayMs);
        }
      }
      return null;
    }

    if (isGrowing && currentHeight !== null) {
      const step = nextHeight - currentHeight;
      if (step <= REPEAT_STEP_MAX_PX) {
        if (
          lastGrowthStep !== null &&
          Math.abs(step - lastGrowthStep) <= REPEAT_TOLERANCE_PX &&
          timestamp - lastGrowthAt <= REPEAT_GAP_MAX_MS
        ) {
          repeatGrowthCount += 1;
        } else {
          repeatGrowthCount = 1;
          repeatGrowthStartAt = timestamp;
        }
        lastGrowthStep = step;
        lastGrowthAt = timestamp;
        if (
          repeatGrowthCount >= REPEAT_GROWTH_LIMIT &&
          timestamp - repeatGrowthStartAt >= REPEAT_GROWTH_DURATION_MS
        ) {
          growthFrozen = true;
          lastGrowthActivityAt = timestamp;
          clearPendingFlush();
          return null;
        }
      } else {
        repeatGrowthCount = 0;
        lastGrowthStep = null;
      }
    } else {
      repeatGrowthCount = 0;
      lastGrowthStep = null;
    }

    clearPendingFlush();
    currentHeight = nextHeight;
    recentChangeTimes.push(timestamp);
    return nextHeight;
  };

  return {
    accept,

    reset: (initialHeight = null) => {
      clearPendingFlush();
      currentHeight =
        initialHeight !== null && Number.isFinite(initialHeight) && initialHeight > 0
          ? clamp(initialHeight)
          : null;
      growthFrozen = false;
      lastGrowthActivityAt = 0;
      recentChangeTimes = [];
      lastGrowthStep = null;
      lastGrowthAt = 0;
      repeatGrowthStartAt = 0;
      repeatGrowthCount = 0;
    },

    dispose: clearPendingFlush,
  };
};
