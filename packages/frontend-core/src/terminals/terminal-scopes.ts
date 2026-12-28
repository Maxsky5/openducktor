import type { RunnerId, WorkspaceSession } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { taskWorktreeQueryOptions } from "../queries/build-runtime";
import type { RunnerScope, TaskPlacement } from "../connection/runner-selection";
import {
  type SessionWorkFolder,
  workFolderDirectory,
} from "../workspace-sessions/session-work-folder";
import type { TerminalScope } from "./use-terminals";

export type TaskTerminalScopeInput = {
  /** The key of the scope in the client, such as its panel owner key. */
  key: string | null;
  workspace: RunnerScope | null;
  taskId: string | null;
  /**
   * The loaded card of the task, or null while it loads. A task change reads its worktree again.
   * The scope stays while the card loads.
   */
  task: (TaskPlacement & { updatedAt: string }) | null;
};

export type TaskTerminalScope = {
  /** The scope, or null without a task. */
  scope: TerminalScope | null;
  /** The task worktree is loading, so terminals cannot start yet. */
  isScopeLoading: boolean;
  /** Why the task worktree read failed, or null. Terminal discovery shows it with a retry. */
  scopeError: string | null;
  /** Reads the task worktree again. */
  retryScope: () => void;
};

/**
 * The terminal scope of a task. Its terminals run on the runner of the task and start in the task
 * worktree.
 */
export const useTaskTerminalScope = ({
  key,
  workspace,
  taskId,
  task,
}: TaskTerminalScopeInput): TaskTerminalScope => {
  const workspaceId = workspace?.workspaceId ?? null;
  // Only a sole checkout can name the runner of an unassigned task.
  const sole = workspace?.checkouts.length === 1 ? workspace.checkouts[0] : undefined;
  const runnerId = task?.runnerId ?? task?.pendingRunnerId ?? sole?.runnerId ?? null;
  const taskVersion = task?.updatedAt ?? null;
  const enabled = key !== null && workspaceId !== null && runnerId !== null && taskId !== null;
  const worktreeOptions = enabled
    ? taskWorktreeQueryOptions({ workspaceId, taskId, taskVersion })
    : taskWorktreeQueryOptions({
        workspaceId: "disabled",
        taskId: "disabled",
      });
  const worktreeQuery = useQuery({ ...worktreeOptions, enabled });
  const workingDirectory = worktreeQuery.data?.workingDirectory ?? null;
  // A failed refresh keeps the worktree that the last read found.
  const scopeError =
    worktreeQuery.isError && worktreeQuery.data === undefined
      ? `Could not read the worktree of task ${taskId}: ${worktreeQuery.error.message}`
      : null;
  const scope = useMemo((): TerminalScope | null => {
    if (key === null || workspaceId === null || runnerId === null || taskId === null) return null;
    return {
      key,
      runnerId,
      context: { workspaceId, taskId },
      workingDirectory,
      workingDirectoryError: scopeError ?? `Task ${taskId} has no available worktree.`,
    };
  }, [key, workspaceId, runnerId, scopeError, taskId, workingDirectory]);
  const { refetch } = worktreeQuery;
  const retryScope = useCallback((): void => {
    if (enabled) void refetch();
  }, [enabled, refetch]);
  return { scope, isScopeLoading: worktreeQuery.isLoading, scopeError, retryScope };
};

/** The terminal scope of a chat. Its terminals start in the saved chat directory. */
export const workspaceSessionTerminalScope = ({
  key,
  workspaceId,
  record,
}: {
  key: string;
  workspaceId: string;
  record: WorkspaceSession;
}): TerminalScope => ({
  key,
  runnerId: record.runnerId,
  context: { kind: "workspace_session", workspaceId, sessionId: record.id },
  ...chatWorkingDirectory(record),
});

/** The terminal scope of a session draft. Its terminals keep their owner when the session starts. */
export const sessionDraftTerminalScope = ({
  key,
  runnerId,
  workspaceId,
  draftId,
  folder,
}: {
  key: string;
  runnerId: RunnerId;
  workspaceId: string;
  draftId: string;
  folder: SessionWorkFolder;
}): TerminalScope => ({
  key,
  runnerId,
  context: { kind: "workspace_session", workspaceId, sessionId: draftId },
  workingDirectory: workFolderDirectory(folder),
  workingDirectoryError: folder.kind === "unavailable" ? folder.reason : "",
  draft: true,
});

function chatWorkingDirectory(
  record: WorkspaceSession,
): Pick<TerminalScope, "workingDirectory" | "workingDirectoryError"> {
  if (record.archivedAt !== null) {
    return {
      workingDirectory: null,
      workingDirectoryError: "This session is archived. Restore it to use terminals.",
    };
  }
  const target = record.executionTarget;
  if (target.kind === "local_worktree" && target.worktreeState === "removed") {
    return {
      workingDirectory: null,
      workingDirectoryError:
        "The worktree of this session was removed. Restore it to create the worktree again.",
    };
  }
  return {
    workingDirectory: target.workingDirectory,
    workingDirectoryError: "This session has no saved directory. Reopen or restore it.",
  };
}
