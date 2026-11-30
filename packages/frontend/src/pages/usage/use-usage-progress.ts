import type { RuntimeKind, UsageIndexProgress } from "@openducktor/contracts";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { isConnectionControlEvent } from "@openducktor/frontend-core/recovery/connection-control-events";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type Carried,
  carryProgress,
  isSummarizing,
  overallFraction,
  shownProgress,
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
};

/** A later read that ends sooner shows no progress, so a short parse never flashes it. */
const SHOW_AFTER_MS = 1_500;

const EMPTY_RUNTIMES: ReadonlySet<string> = new Set();
const EMPTY_ELIGIBLE = { key: "", set: EMPTY_RUNTIMES };

/**
 * The parse progress of the host's usage index while `active`. The host publishes it only while
 * a read parses new history. A first read shows at once: it takes a while, and the page has
 * nothing else to show. A later read shows once it has parsed for `SHOW_AFTER_MS`.
 *
 * When `enabledRuntimes` changes, carried progress from the previous runtime set is discarded and
 * incoming progress entries outside the current eligible set are ignored.
 */
export const useUsageProgress = (
  active: boolean,
  enabledRuntimes: readonly RuntimeKind[],
): UsageProgressState | null => {
  const host = useHostConnection();
  const runtimesKey = useMemo(() => [...enabledRuntimes].sort().join(","), [enabledRuntimes]);
  const eligibleRef = useRef<{ key: string; set: ReadonlySet<string> }>(EMPTY_ELIGIBLE);
  const [state, setState] = useState<
    (UsageProgressState & { carried: Carried; first: boolean; runtimesKey: string }) | null
  >(null);
  const [visibleKey, setVisibleKey] = useState<string | null>(null);
  const currentState = state?.runtimesKey === runtimesKey ? state : null;
  const visible = visibleKey === runtimesKey;
  const seenSinceMs = currentState?.seenSinceMs ?? null;
  useEffect(() => {
    if (eligibleRef.current.key === runtimesKey) return;
    eligibleRef.current = {
      key: runtimesKey,
      set: runtimesKey ? new Set(enabledRuntimes) : EMPTY_RUNTIMES,
    };
  }, [enabledRuntimes, runtimesKey]);
  useEffect(() => {
    if (seenSinceMs === null) return;
    const timer = setTimeout(
      () => setVisibleKey(runtimesKey),
      Math.max(0, seenSinceMs + SHOW_AFTER_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [runtimesKey, seenSinceMs]);
  useEffect(() => {
    if (!active) return;
    let closed = false;
    let stop: (() => void) | null = null;
    void host
      .subscribeUsageProgress((event) => {
        if (closed || isConnectionControlEvent(event)) return;
        const { key, set: eligible } = eligibleRef.current;
        if (eligible.size === 0) return;
        const runtimes = event.runtimes.filter((entry) => eligible.has(entry.runtime));
        if (event.runtimes.length > 0 && runtimes.length === 0) return;
        const filtered: UsageIndexProgress = { ...event, runtimes };
        setState((current) => {
          const base = current?.runtimesKey === key ? current : null;
          const carried = carryProgress(base?.carried ?? null, filtered);
          const progress = shownProgress(carried);
          // The weights of the share settle once every runtime knows its sessions; the share
          // that the page showed stays.
          const share = Math.max(base?.share ?? 0, overallFraction(progress));
          return {
            carried,
            progress,
            share,
            summarizing: isSummarizing(progress),
            seenSinceMs: base?.seenSinceMs ?? Date.now(),
            first: (base?.first ?? false) || filtered.first,
            runtimesKey: key,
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
      setVisibleKey(null);
    };
  }, [active, host]);
  if (!active || !currentState || !(visible || currentState.first)) return null;
  return {
    progress: currentState.progress,
    share: currentState.share,
    summarizing: currentState.summarizing,
    seenSinceMs: currentState.seenSinceMs,
  };
};
