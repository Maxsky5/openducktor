import type {
  EffectiveRepoConfig,
  RepoConfig,
  WorkspaceAgentStudioStateAction,
} from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { connectionHost } from "@openducktor/frontend-core/connection/client-connection";
const pendingWrites = new WeakMap<QueryClient, Map<string, Promise<void>>>();

export const applyWorkspaceAgentStudioStateAction = ({
  queryClient,
  workspaceId,
  action,
}: {
  queryClient: QueryClient;
  workspaceId: string;
  action: WorkspaceAgentStudioStateAction;
}): Promise<RepoConfig> => {
  let workspaceWrites = pendingWrites.get(queryClient);
  if (!workspaceWrites) {
    workspaceWrites = new Map();
    pendingWrites.set(queryClient, workspaceWrites);
  }
  const previous = workspaceWrites.get(workspaceId) ?? Promise.resolve();
  const write = previous.then(async () => {
    const repoConfig = await connectionHost(queryClient).workspaceApplyAgentStudioStateAction(
      workspaceId,
      action,
    );
    const { queryKey } = repoConfigQueryOptions(workspaceId);
    await queryClient.cancelQueries({ queryKey, exact: true }, { revert: false });
    // The write returns the saved config, and the query holds the effective config.
    queryClient.setQueriesData<EffectiveRepoConfig>({ queryKey }, (current) =>
      current ? { ...current, agentStudioState: repoConfig.agentStudioState } : current,
    );
    return repoConfig;
  });
  const settled = write.then(
    () => undefined,
    () => undefined,
  );
  workspaceWrites.set(workspaceId, settled);
  const clearSettledWrite = () => {
    if (workspaceWrites.get(workspaceId) === settled) {
      workspaceWrites.delete(workspaceId);
    }
  };
  void settled.then(clearSettledWrite);
  return write;
};
