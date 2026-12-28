import { workspaceScopeValue } from "./workspace-scope";
import type { WorkspaceRef } from "@openducktor/contracts";
import type { TaskWorktreeSummary } from "@openducktor/contracts";
import { queryOptions } from "@tanstack/react-query";
import type { ScheduleTask } from "../lib/scheduling";
import { withTimeout } from "../lib/with-timeout";
import { connectionHost } from "../connection/client-connection";

type TaskWorktreeQueryInput = WorkspaceRef & {
  taskId: string;
  taskVersion?: string | null;
};
type TaskWorktreeQueryOptionsInput = TaskWorktreeQueryInput & {
  scheduleTask?: ScheduleTask;
};

const TASK_WORKTREE_STALE_TIME_MS = 30_000;
export const TASK_WORKTREE_TIMEOUT_MS = 5_000;

export const taskWorktreeQueryKeys = {
  all: ["task-worktree"] as const,
  taskWorktree: ({ workspaceId, taskId, taskVersion = null }: TaskWorktreeQueryInput) =>
    taskVersion == null
      ? ([...taskWorktreeQueryKeys.all, workspaceScopeValue({ workspaceId }), taskId] as const)
      : ([
          ...taskWorktreeQueryKeys.all,
          workspaceScopeValue({ workspaceId }),
          taskId,
          taskVersion,
        ] as const),
};

export const taskWorktreeQueryOptions = ({
  workspaceId,
  taskId,
  scheduleTask: scheduler,
  taskVersion = null,
}: TaskWorktreeQueryOptionsInput) =>
  queryOptions({
    queryKey: taskWorktreeQueryKeys.taskWorktree({ workspaceId, taskId, taskVersion }),
    queryFn: ({ client }): Promise<TaskWorktreeSummary | null> =>
      withTimeout(
        connectionHost(client).taskWorktreeGet({ workspaceId }, taskId),
        TASK_WORKTREE_TIMEOUT_MS,
        `Timed out after ${TASK_WORKTREE_TIMEOUT_MS}ms while loading task worktree.`,
        scheduler,
      ),
    retry: false,
    staleTime: TASK_WORKTREE_STALE_TIME_MS,
  });
