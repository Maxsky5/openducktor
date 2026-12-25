import {
  type DefaultError,
  type QueryClient,
  type QueryKey,
  QueryObserver,
  type QueryObserverOptions,
  skipToken,
} from "@tanstack/react-query";
import { useState } from "react";
import { scheduleTask } from "../lib/scheduling";

/** How long the first content of a dialog can come from an early read, from the start of the read. */
export const EARLY_DIALOG_READ_MS = 2_000;

type ReadOptions<TQueryFnData, TError, TQueryKey extends QueryKey> = QueryObserverOptions<
  TQueryFnData,
  TError,
  TQueryFnData,
  TQueryFnData,
  TQueryKey
>;

/**
 * An early read has its own cache entry. So a dialog never joins it, a failure reaches no other
 * view, and it leaves no fresh data in the entry of the read that it copies.
 */
const earlyReadKey = (queryKey: QueryKey): QueryKey => ["early-dialog-read", ...queryKey];

/**
 * Starts a copy of a dialog read before the dialog opens, such as when the pointer rests on its
 * action. An early read that runs or has its result starts nothing. The cache drops the result
 * after `EARLY_DIALOG_READ_MS`.
 */
export function startEarlyDialogRead<
  TQueryFnData,
  TError = DefaultError,
  TQueryKey extends QueryKey = QueryKey,
>(queryClient: QueryClient, options: ReadOptions<TQueryFnData, TError, TQueryKey>): void {
  const queryKey = earlyReadKey(options.queryKey);
  const state = queryClient.getQueryState(queryKey);
  if (state && (state.fetchStatus !== "idle" || state.status === "success")) return;
  const { queryFn } = options;
  if (!queryFn || queryFn === skipToken) return;
  const observer = new QueryObserver<TQueryFnData, TError>(queryClient, {
    queryKey,
    queryFn: (context) => queryFn({ ...context, queryKey: options.queryKey }),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  // The subscription starts the read and keeps its result, which an unused read would lose.
  scheduleTask(observer.subscribe(ignoreResult), EARLY_DIALOG_READ_MS);
}

const ignoreResult = (): void => {};

/** The result of the early copy of a read, or undefined without a result. */
export const earlyDialogResult = <
  TQueryFnData,
  TError = DefaultError,
  TQueryKey extends QueryKey = QueryKey,
>(
  queryClient: QueryClient,
  options: ReadOptions<TQueryFnData, TError, TQueryKey>,
): TQueryFnData | undefined => {
  const state = queryClient.getQueryState<TQueryFnData, TError>(earlyReadKey(options.queryKey));
  return state?.status === "success" ? state.data : undefined;
};

/**
 * The early content of an opening, or null. A dialog shows it until its own reads end for the first
 * time. Without early content at the opening, the dialog shows its loader.
 */
export function useEarlyDialogContent<Content>(
  isOpen: boolean,
  isReading: boolean,
  readEarly: () => Content | null,
): Content | null {
  const [opening, setOpening] = useState<{ early: Content | null } | null>(null);
  if (!isOpen) {
    if (opening) setOpening(null);
    return null;
  }
  if (!opening) {
    const early = isReading ? readEarly() : null;
    setOpening({ early });
    return early;
  }
  if (opening.early !== null && !isReading) {
    setOpening({ early: null });
    return null;
  }
  return opening.early;
}
