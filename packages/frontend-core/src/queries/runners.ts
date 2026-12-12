import type { RunnerId, RunnersListResult } from "@openducktor/contracts";
import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

export const runnerQueryKeys = {
  list: ["runners"] as const,
};

/** The host runs one embedded runner for its whole life, so the list of a connection stays valid. */
export const runnersListQueryOptions = () =>
  queryOptions({
    queryKey: runnerQueryKeys.list,
    queryFn: ({ client }): Promise<RunnersListResult> => connectionHost(client).runnersList(),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });

const selectEmbeddedRunnerId = ({ runners }: RunnersListResult): RunnerId => {
  const runner = runners.find((entry) => entry.embedded);
  if (!runner)
    throw new Error("The host has no local runner. Restart OpenDucktor, then try again.");
  return runner.runnerId;
};

/** The runner of the host process, for machine commands without a workspace. */
export const loadEmbeddedRunnerId = async (queryClient: QueryClient): Promise<RunnerId> =>
  selectEmbeddedRunnerId(await queryClient.ensureQueryData(runnersListQueryOptions()));

/** The runner of the host process, or null while the runner list loads. */
export const useEmbeddedRunnerId = (): RunnerId | null => {
  const { data } = useQuery({ ...runnersListQueryOptions(), select: selectEmbeddedRunnerId });
  return data ?? null;
};
