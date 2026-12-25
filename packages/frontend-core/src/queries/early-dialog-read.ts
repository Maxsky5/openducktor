import {
  type DefaultError,
  type QueryClient,
  type QueryKey,
  QueryObserver,
  type QueryObserverOptions,
} from "@tanstack/react-query";
import { scheduleTask } from "../lib/scheduling";

/** How long the content of a dialog can come from an early read. The open dialog reads again. */
export const EARLY_DIALOG_READ_MS = 2_000;

type EarlyReadOptions<
  TQueryFnData,
  TError,
  TData,
  TQueryKey extends QueryKey,
> = QueryObserverOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey>;

/** A read with a zero stale time can fill a dialog for a moment. Other reads keep their own time. */
const earlyObserver = <TQueryFnData, TError, TData, TQueryKey extends QueryKey>(
  queryClient: QueryClient,
  options: EarlyReadOptions<TQueryFnData, TError, TData, TQueryKey>,
) =>
  new QueryObserver(
    queryClient,
    options.staleTime === 0 ? { ...options, staleTime: EARLY_DIALOG_READ_MS } : options,
  );

/**
 * Starts a read of a dialog before the dialog opens, such as when the pointer rests on its action.
 * A fresh or running read starts nothing. The cache keeps the read for `EARLY_DIALOG_READ_MS` from
 * its start, unless the dialog opens. A failed read stays silent.
 */
export function startEarlyDialogRead<
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  queryClient: QueryClient,
  options: EarlyReadOptions<TQueryFnData, TError, TData, TQueryKey>,
): void {
  const observer = earlyObserver(queryClient, options);
  const { isStale, fetchStatus } = observer.getCurrentResult();
  if (!isStale || fetchStatus !== "idle") return;
  // The subscription starts the read and keeps its result, which an unused read would lose.
  scheduleTask(observer.subscribe(ignoreResult), EARLY_DIALOG_READ_MS);
}

/** Whether a dialog that opens now can show the result of the read while it reads again. */
export function hasEarlyDialogRead<
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  queryClient: QueryClient,
  options: EarlyReadOptions<TQueryFnData, TError, TData, TQueryKey>,
): boolean {
  const { isStale, status } = earlyObserver(queryClient, options).getCurrentResult();
  return status === "success" && !isStale;
}

const ignoreResult = (): void => {};
