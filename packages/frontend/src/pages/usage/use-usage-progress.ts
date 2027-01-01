import type { RuntimeKind, UsageIndexProgress } from "@openducktor/contracts";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { isConnectionControlEvent } from "@openducktor/frontend-core/recovery/connection-control-events";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type Carried,
  addRunnerProgress,
  isSummarizing,
  overallFraction,
  raiseShares,
} from "./usage-progress";

/**
 * The progress that the page shows: the progress of each runtime, the overall share, which never
 * goes back, whether the read builds the daily totals, and when the page saw its first event.
 */
export type UsageProgressState = {
  progress: UsageIndexProgress;
  share: number;
  summarizing: boolean;
  seenSinceMs: number;
  /** The share of each runner, by its ID. It never goes back either. */
  shares: ReadonlyMap<string, number>;
};

/** A later read that ends sooner shows no progress, so a short parse never flashes it. */
const SHOW_AFTER_MS = 1_500;

type Eligible = {
  generation: number;
  set: ReadonlySet<RuntimeKind>;
  /** The only runner of the report, or null for all runners. */
  runnerId: string | null;
};
const EMPTY_ELIGIBLE: Eligible = { generation: 0, set: new Set(), runnerId: null };

/**
 * The parse progress of the host's usage index while `active`. The host publishes it only while
 * a read parses new history. A first read shows at once: it takes a while, and the page has
 * nothing else to show, unless another runner can answer meanwhile. A later read shows once it has parsed for `SHOW_AFTER_MS`.
 *
 * When `enabledRuntimes` or `runnerId` changes, carried progress from the previous selection is
 * discarded, and incoming progress of other runtimes and runners is ignored.
 */
export const useUsageProgress = (
  active: boolean,
  enabledRuntimes: readonly RuntimeKind[],
  scopeKey: string,
  runnerId: string | null,
  /** True when other runners can answer soon, so a first read waits like a later one. */
  othersCanAnswer: boolean,
): UsageProgressState | null => {
  const host = useHostConnection();
  const runtimesKey = useMemo(
    () => JSON.stringify([scopeKey, runnerId, ...enabledRuntimes]),
    [enabledRuntimes, runnerId, scopeKey],
  );
  const [trackedRuntimes, setTrackedRuntimes] = useState({ key: runtimesKey, generation: 0 });
  if (trackedRuntimes.key !== runtimesKey) {
    setTrackedRuntimes({ key: runtimesKey, generation: trackedRuntimes.generation + 1 });
  }
  const { generation } = trackedRuntimes;
  const eligibleRef = useRef(EMPTY_ELIGIBLE);
  const [state, setState] = useState<
    | (UsageProgressState & {
        carried: ReadonlyMap<string, Carried>;
        first: boolean;
        generation: number;
      })
    | null
  >(null);
  const [visibleGeneration, setVisibleGeneration] = useState<number | null>(null);
  const currentState = state?.generation === generation ? state : null;
  const visible = visibleGeneration === generation;
  const seenSinceMs = currentState?.seenSinceMs ?? null;
  useEffect(() => {
    eligibleRef.current = { generation, set: new Set(enabledRuntimes), runnerId };
  }, [enabledRuntimes, generation, runnerId]);
  useEffect(() => {
    if (seenSinceMs === null) return;
    const timer = setTimeout(
      () => setVisibleGeneration(generation),
      Math.max(0, seenSinceMs + SHOW_AFTER_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [generation, seenSinceMs]);
  useEffect(() => {
    if (!active) return;
    let closed = false;
    let stop: (() => void) | null = null;
    void host
      .subscribeUsageProgress((event) => {
        if (closed || isConnectionControlEvent(event)) return;
        const {
          generation: currentGeneration,
          set: eligible,
          runnerId: only,
        } = eligibleRef.current;
        if (only !== null && event.runnerId !== undefined && event.runnerId !== only) return;
        if (eligible.size === 0) return;
        const runtimes = event.runtimes.filter((entry) => eligible.has(entry.runtime));
        if (event.runtimes.length > 0 && runtimes.length === 0) return;
        const filtered: UsageIndexProgress = { ...event, runtimes };
        setState((current) => {
          const base = current?.generation === currentGeneration ? current : null;
          const { carried, progress } = addRunnerProgress(base?.carried, filtered);
          // The weights of the share settle once every runtime knows its sessions; the share
          // that the page showed stays.
          const share = Math.max(base?.share ?? 0, overallFraction(progress));
          return {
            carried,
            progress,
            share,
            shares: raiseShares(base?.shares ?? new Map(), carried),
            summarizing: isSummarizing(progress),
            seenSinceMs: base?.seenSinceMs ?? Date.now(),
            first: (base?.first ?? false) || filtered.first,
            generation: currentGeneration,
          };
        });
      })
      .then((unsubscribe) => {
        if (closed) unsubscribe();
        else stop = unsubscribe;
      })
      .catch((cause: unknown) => console.error("Usage progress subscription failed", cause));
    return () => {
      closed = true;
      stop?.();
      setState(null);
      setVisibleGeneration(null);
    };
  }, [active, host]);
  return active && currentState && (visible || (currentState.first && !othersCanAnswer))
    ? currentState
    : null;
};
