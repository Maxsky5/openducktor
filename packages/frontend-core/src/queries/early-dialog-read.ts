import {
  type DefaultError,
  hashKey,
  type QueryClient,
  type QueryKey,
  QueryObserver,
  type QueryObserverOptions,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { scheduleTask } from "../lib/scheduling";

/**
 * How long a dialog can use an early read after that read ended. The dialog reads older data again
 * and blocks Confirm until that read ends.
 */
export const DIALOG_READ_FRESH_MS = 2_000;

/**
 * Starts a read of a dialog before the dialog opens, such as when the pointer rests on its action.
 * A fresh or running read starts nothing. The cache keeps the read for `DIALOG_READ_FRESH_MS` from
 * its start, unless the dialog opens. A failed read stays silent, and the dialog reads it again.
 */
export function startEarlyDialogRead<
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  queryClient: QueryClient,
  options: QueryObserverOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey>,
): void {
  const observer = new QueryObserver(queryClient, options);
  const { isStale, fetchStatus } = observer.getCurrentResult();
  if (!isStale || fetchStatus !== "idle") return;
  // The subscription starts the read and keeps its result, which an unused read would lose.
  scheduleTask(observer.subscribe(ignoreResult), DIALOG_READ_FRESH_MS);
}

const ignoreResult = (): void => {};

/**
 * Expires the reads of a dialog when it closes. The next opening then uses a new early read or
 * reads again, and never uses the data of an earlier opening.
 */
export function useExpiringDialogReads(isOpen: boolean, queryKeys: readonly QueryKey[]): void {
  const queryClient = useQueryClient();
  const openHashes = isOpen ? queryKeys.map((key) => hashKey(key)).join(HASH_SEPARATOR) : "";
  useEffect(() => {
    if (openHashes === "") return;
    return () => {
      for (const queryHash of openHashes.split(HASH_SEPARATOR))
        queryClient.getQueryCache().get(queryHash)?.invalidate();
    };
  }, [openHashes, queryClient]);
}

const HASH_SEPARATOR = "\u001f";
