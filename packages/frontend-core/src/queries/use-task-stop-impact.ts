import type { TaskRemovalPreview, TaskStopImpactOperation } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useActiveWorkspaceContext } from "../app-state/app-state-contexts";
import { errorMessage } from "../lib/errors";
import { taskStopImpactQueryOptions } from "./task-stop-impact";

export type TaskStopImpactState = {
  stoppableSessionCount: number | null;
  /** The existing task worktrees that the action removes, or null when the host omits it. */
  removedWorktreeCount: number | null;
  /** The files that the action deletes in task folders that Git no longer tracks. */
  leftoverFileCount: number;
  isLoading: boolean;
  error: string | null;
  /** Reads the session count again, for example after a failed read. */
  retry: () => void;
};

type UseTaskStopImpactArgs = {
  taskIds: string[];
  /** The operation to preview. Null reads nothing. */
  preview: TaskRemovalPreview<TaskStopImpactOperation> | null;
  enabled: boolean;
};

export function useTaskStopImpact({
  taskIds,
  preview,
  enabled,
}: UseTaskStopImpactArgs): TaskStopImpactState {
  const { activeWorkspace } = useActiveWorkspaceContext();
  const shouldRead = enabled && preview !== null && activeWorkspace !== null && taskIds.length > 0;
  const query = useQuery({
    ...taskStopImpactQueryOptions({
      workspaceId: activeWorkspace?.workspaceId ?? "disabled",
      taskIds,
      preview,
    }),
    enabled: shouldRead,
  });
  const retry = () => {
    void query.refetch();
  };
  // A failed read shows no count.
  const failed = shouldRead && query.isError;
  // A closing confirmation keeps its last count, so its exit shows no change.
  const data = failed ? undefined : query.data;
  return {
    stoppableSessionCount: data?.stoppableSessionCount ?? null,
    removedWorktreeCount: data?.removedWorktreeCount ?? null,
    leftoverFileCount: data?.leftoverFileCount ?? 0,
    // Cached data or an error can stay on screen during a new read. Block Confirm until it ends.
    isLoading: shouldRead && (query.isPending || query.isFetching),
    error: failed ? errorMessage(query.error) : null,
    retry,
  };
}
