import {
  type BranchUpdateResult,
  REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useHostCapability } from "../connection/use-host-capability";
import { branchAutoUpdateQueryOptions } from "../queries/branch-auto-update";

/** A result that the user must act on. */
export type BranchUpdateProblem = Extract<
  BranchUpdateResult,
  { outcome: "not_updated" | "failed" }
>;

export const branchUpdateProblem = (
  result: BranchUpdateResult | null | undefined,
): BranchUpdateProblem | null =>
  result?.outcome === "not_updated" || result?.outcome === "failed" ? result : null;

/** True when the host can update branches. Without it, a client hides the option. */
export const useBranchAutoUpdateSupport = (): boolean =>
  useHostCapability(REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY);

/** The problem of the last automatic update of one checkout. */
export const useBranchUpdateProblem = ({
  workspaceId,
  runnerId,
}: RunnerWorkspaceRef): BranchUpdateProblem | null => {
  const supported = useBranchAutoUpdateSupport();
  const { data } = useQuery(branchAutoUpdateQueryOptions(supported ? workspaceId : null));
  return branchUpdateProblem(data?.checkouts.find((row) => row.runnerId === runnerId)?.result);
};

/** The automatic updates of several workspaces on every online runner. */
export const useBranchUpdates = (workspaceIds: readonly string[]) => {
  const supported = useBranchAutoUpdateSupport();
  return useQueries({
    queries: supported ? workspaceIds.map((id) => branchAutoUpdateQueryOptions(id)) : [],
    combine: (reads) => ({
      error: reads.find(({ error }) => error)?.error ?? null,
      /** Null while the first update runs, and undefined without automatic updates. */
      resultOf: ({ workspaceId, runnerId }: RunnerWorkspaceRef) =>
        reads
          .find(({ data }) => data?.workspaceId === workspaceId)
          ?.data?.checkouts.find((row) => row.runnerId === runnerId)?.result,
      hasProblem: (runnerId: string): boolean =>
        reads.some(({ data }) =>
          data?.checkouts.some(
            (row) => row.runnerId === runnerId && branchUpdateProblem(row.result) !== null,
          ),
        ),
    }),
  });
};
