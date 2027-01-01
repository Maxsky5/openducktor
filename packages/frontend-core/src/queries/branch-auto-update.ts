import {
  type BranchAutoUpdateSnapshot,
  checkoutForRunner,
  type RunnerWorkspaceRef,
  type WorkspaceRecord,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";
import { connectionHost, connectionOf } from "../connection/client-connection";
import { observeHostStream } from "./observe-host-stream";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "./skipped-query";
import { refreshWorkingDirectoryViews } from "./working-directory-refresh";
import { workspaceScopeValue } from "./workspace-scope";

const branchAutoUpdateQueryKeys = {
  all: ["branch-auto-update"] as const,
  workspace: (workspace: WorkspaceRef) =>
    [...branchAutoUpdateQueryKeys.all, "workspace", workspaceScopeValue(workspace)] as const,
  skipped: ["branch-auto-update", SKIPPED_QUERY_KEY_SEGMENT] as const,
};

/** The last automatic update of each online checkout. It is a skipped read without a workspace. */
export const branchAutoUpdateQueryOptions = (workspaceId: string | null) =>
  workspaceId === null
    ? skippedQueryOptions<BranchAutoUpdateSnapshot, QueryKey>({
        queryKey: branchAutoUpdateQueryKeys.skipped,
        staleTime: Number.POSITIVE_INFINITY,
      })
    : queryOptions<BranchAutoUpdateSnapshot, Error, BranchAutoUpdateSnapshot, QueryKey>({
        queryKey: branchAutoUpdateQueryKeys.workspace({ workspaceId }),
        queryFn: ({ client }) => connectionHost(client).branchAutoUpdateStatusGet({ workspaceId }),
        // The host event stream replaces this snapshot, so the read never goes stale on its own.
        staleTime: Number.POSITIVE_INFINITY,
      });

/** Stores the results. A read in progress could return an older snapshot, so it stops first. */
const replaceBranchUpdates = async (
  queryClient: QueryClient,
  snapshot: BranchAutoUpdateSnapshot,
): Promise<void> => {
  const queryKey = branchAutoUpdateQueryKeys.workspace(snapshot);
  await queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData(queryKey, snapshot);
};

/** Updates the branch of one checkout now. The event of the host refreshes its views. */
export const runBranchUpdate = async (
  queryClient: QueryClient,
  checkout: RunnerWorkspaceRef,
): Promise<void> =>
  replaceBranchUpdates(
    queryClient,
    await connectionHost(queryClient).branchAutoUpdateRun(checkout),
  );

/**
 * Keeps the automatic update results current from the host event stream. A new update that moved a
 * branch also refreshes the views of its checkout. After a lost connection, the recovery reads the
 * views again, so a reconnect with missed events reads only the results here. Returns the
 * unsubscribe.
 */
export const observeBranchAutoUpdates = (
  queryClient: QueryClient,
  openWorkspaces: () => readonly Pick<WorkspaceRecord, "workspaceId" | "checkouts">[],
): (() => void) => {
  const connection = connectionOf(queryClient);
  /** The time of the last `updated` result of each checkout, because an event repeats old ones. */
  const seen = new Map<string, string>();

  const refreshUpdatedCheckouts = ({ workspaceId, checkouts }: BranchAutoUpdateSnapshot) => {
    for (const { runnerId, result } of checkouts) {
      if (result?.outcome !== "updated") continue;
      const key = JSON.stringify([workspaceId, runnerId]);
      if (seen.get(key) === result.checkedAt) continue;
      seen.set(key, result.checkedAt);
      const workspace = openWorkspaces().find((entry) => entry.workspaceId === workspaceId);
      const checkout = workspace && checkoutForRunner(workspace, runnerId);
      if (checkout)
        refreshWorkingDirectoryViews(queryClient, { runnerId, workspaceId }, checkout.repoPath);
    }
  };

  return observeHostStream(connection, {
    subscribe: connection.host.subscribeBranchAutoUpdates,
    onEvent: async (event) => {
      await replaceBranchUpdates(queryClient, event);
      refreshUpdatedCheckouts(event);
    },
    onMissedEvents: () =>
      queryClient.invalidateQueries({ queryKey: branchAutoUpdateQueryKeys.all }),
    warning: { id: "branch-auto-updates", title: "Automatic branch updates may be out of date" },
  });
};
