import { type QueryKey, queryOptions, skipToken } from "@tanstack/react-query";

export const SKIPPED_QUERY_KEY_SEGMENT = "skipped";

type SkippedQueryOptionsArgs<TQueryKey extends QueryKey> = {
  queryKey: TQueryKey;
  staleTime: number;
};

export const skippedQueryOptions = <TData, TQueryKey extends QueryKey = QueryKey>({
  queryKey,
  staleTime,
}: SkippedQueryOptionsArgs<TQueryKey>) =>
  queryOptions<TData, Error, TData, TQueryKey>({ queryKey, queryFn: skipToken, staleTime });
