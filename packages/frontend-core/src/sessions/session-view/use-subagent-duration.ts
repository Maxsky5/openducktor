import { useCallback, useSyncExternalStore } from "react";
import type { AppVisibility } from "../../platform/app-visibility";
import type { SubagentMeta } from "../messages/agent-chat-message-card-model.types";
import { formatAgentDuration } from "../transcript/format-agent-duration";
import { readSubagentDurationMs } from "./subagent-activity";
import { isActiveSubagentRowState, subagentRowState } from "./subagent-list";

/** True while a subagent runs or waits for input. Every surface ticks its time only then. */
export const isSubagentActive = (meta: SubagentMeta): boolean =>
  isActiveSubagentRowState(subagentRowState(meta, 0));

/** Align the shared tick to the first card. Each card reads elapsed time from its own start. */
export function createSubagentClock(visibility: AppVisibility) {
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout>;
  let unsubscribe: () => void;

  return (start: number, notify: () => void) => {
    listeners.add(notify);
    if (listeners.size === 1) {
      const tick = () => {
        timer = setTimeout(tick, 1_000 - (Math.max(0, Date.now() - start) % 1_000));
        for (const listener of listeners) listener();
      };
      unsubscribe = visibility.subscribe(() => {
        clearTimeout(timer);
        if (!visibility.isHidden()) tick();
      });
      if (!visibility.isHidden()) tick();
    }
    return () => {
      listeners.delete(notify);
      if (listeners.size === 0) {
        clearTimeout(timer);
        unsubscribe();
      }
    };
  };
}

const noop = () => {};

export function useSubagentDuration(
  meta: SubagentMeta,
  clock: ReturnType<typeof createSubagentClock>,
  visible = true,
): string | null {
  return useSubagentRowDuration(
    isSubagentActive(meta) ? meta.startedAtMs : undefined,
    readSubagentDurationMs(meta),
    clock,
    visible,
  );
}

export function useSubagentRowDuration(
  start: number | undefined,
  durationMs: number | null,
  clock: ReturnType<typeof createSubagentClock>,
  visible = true,
): string | null {
  const subscribe = useCallback(
    (notify: () => void) => (visible && start !== undefined ? clock(start, notify) : noop),
    [clock, start, visible],
  );
  const read = () =>
    start === undefined ? null : Math.max(0, Math.floor((Date.now() - start) / 1_000));
  const seconds = useSyncExternalStore(subscribe, read, read);
  if (seconds !== null) {
    return seconds < 60 ? `${seconds}s` : formatAgentDuration(seconds * 1_000);
  }
  return durationMs === null ? null : formatAgentDuration(durationMs);
}
