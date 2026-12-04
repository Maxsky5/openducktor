import { connectionOf } from "../../connection/client-connection";
import type { HostClient } from "@openducktor/host-client";
import { matchQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../../lib/errors";
import type { ClientFeedback } from "../../platform/client-feedback";
import { invalidatePullRequestReviewContextQueries } from "../../queries/pull-request-review";
import { workspaceListQueryOptions } from "../../queries/workspace";
import type {
  PendingMergedPullRequest,
  TaskPullRequestOperations,
} from "../../types/task-pull-request";
import type { RunTaskMutationWithChatDraftCleanupInput } from "./task-chat-draft-cleanup";
import type { TaskMutationRunner } from "./task-mutation-runner";
import { requireActiveRepo, requireWorkspaceRef } from "./task-operations-model";
import { refreshTaskWorktreeAfterOperation } from "./task-worktree-settlement";
import type { UseTaskOperationsResult } from "./task-operations-types";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import type { CloseTaskOptions } from "../../types/task-close";

export type TaskPullRequestHostPort = Pick<
  HostClient,
  "taskPullRequestDetect" | "taskPullRequestLinkMerged" | "taskPullRequestUnlink"
>;

export type TaskPullRequestChatDraftCleanupPort = {
  runMutation: <TResult>(
    input: RunTaskMutationWithChatDraftCleanupInput<TResult>,
  ) => Promise<TResult>;
};

type Args = {
  activeRepoPath: string | null;
  activeWorkspaceId: string | null;
  tasks: readonly TaskCard[];
  refreshTaskData: UseTaskOperationsResult["refreshTaskData"];
  runTaskMutation: TaskMutationRunner["runTaskMutation"];
  pullRequestHostPort: TaskPullRequestHostPort;
  feedback: ClientFeedback;
  taskChatDraftCleanup: TaskPullRequestChatDraftCleanupPort;
};

/**
 * Finish PR requests in their own repo after workspace changes.
 * Keep a ref so guards see changes before React renders.
 */
export function useTaskPullRequestOperations({
  activeRepoPath,
  activeWorkspaceId,
  tasks,
  refreshTaskData,
  runTaskMutation,
  pullRequestHostPort,
  feedback,
  taskChatDraftCleanup,
}: Args): TaskPullRequestOperations {
  const queryClient = useQueryClient();
  const { backgroundOperations } = connectionOf(queryClient);
  const [operations, setOperations] = useState(() => new Map<string, Operation>());
  const operationsRef = useRef(operations);
  const activeRepoPathRef = useRef(activeRepoPath);
  const activeWorkspaceIdRef = useRef(activeWorkspaceId);

  const updateOperation = useCallback((task: TaskKey, operation: Operation | null): void => {
    const next = new Map(operationsRef.current);
    const key = taskKey(task);
    if (operation) {
      if (next.get(key)?.phase === "detecting" && operation.phase === "confirming") {
        // Move a new confirmation to the back so it cannot replace the one shown.
        next.delete(key);
      }
      next.set(key, operation);
    } else {
      next.delete(key);
    }
    operationsRef.current = next;
    setOperations(next);
  }, []);

  const activeOperations = useMemo(
    () =>
      [...operations.values()].filter(
        (operation) =>
          operation.repoPath === activeRepoPath && operation.workspaceId === activeWorkspaceId,
      ),
    [activeRepoPath, activeWorkspaceId, operations],
  );
  const detectingPullRequestTaskIds = useMemo(
    () =>
      new Set(
        activeOperations
          .filter((operation) => operation.phase === "detecting")
          .map((operation) => operation.taskId),
      ),
    [activeOperations],
  );
  const linkingMergedPullRequestTaskId =
    activeOperations.find((operation) => operation.phase === "linking")?.taskId ?? null;
  const unlinkingPullRequestTaskIds = useMemo(
    () =>
      new Set(
        activeOperations
          .filter((operation) => operation.phase === "unlinking")
          .map((operation) => operation.taskId),
      ),
    [activeOperations],
  );
  const pendingMergedOperation =
    activeOperations.find(
      (operation): operation is MergedOperation => operation.phase === "confirming",
    ) ?? null;
  const pendingMergedPullRequest = useMemo(
    () =>
      pendingMergedOperation
        ? {
            taskId: pendingMergedOperation.taskId,
            taskTitle: pendingMergedOperation.taskTitle,
            taskRemoveWorktreeOnClose: pendingMergedOperation.taskRemoveWorktreeOnClose,
            pullRequest: pendingMergedOperation.pullRequest,
            ...(pendingMergedOperation.errorMessage && {
              errorMessage: pendingMergedOperation.errorMessage,
            }),
          }
        : null,
    [pendingMergedOperation],
  );

  useLayoutEffect(() => {
    activeRepoPathRef.current = activeRepoPath;
    activeWorkspaceIdRef.current = activeWorkspaceId;
  }, [activeRepoPath, activeWorkspaceId]);

  useLayoutEffect(() => {
    const queryKey = workspaceListQueryOptions().queryKey;
    const cache = queryClient.getQueryCache();
    const dropClosed = (): void => {
      const openWorkspaces = queryClient.getQueryData(queryKey);
      if (!openWorkspaces) return;
      for (const operation of operationsRef.current.values()) {
        const isOpen = openWorkspaces.some(
          (workspace) =>
            workspace.workspaceId === operation.workspaceId &&
            workspace.repoPath === operation.repoPath,
        );
        if (isOpen || operation.phase === "unlinking" || operation.phase === "linking") continue;
        updateOperation(operation, null);
      }
    };
    dropClosed();
    // A render observer can miss closure when Query batches close and reopen updates.
    return cache.subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        matchQuery({ queryKey, exact: true }, event.query)
      )
        dropClosed();
    });
  }, [queryClient, updateOperation]);

  const syncPullRequests = useCallback(
    async (taskId: string): Promise<void> => {
      let operation: Operation | null = null;
      try {
        const repoPath = requireActiveRepo(activeRepoPath);
        const scope = requireWorkspaceRef(repoPath, activeWorkspaceId);
        operation = { ...scope, taskId, phase: "detecting" };
        if (operationsRef.current.has(taskKey(operation))) {
          return;
        }
        updateOperation(operation, operation);
        const detectedTask = tasks.find((task) => task.id === taskId);
        const taskTitle = detectedTask?.title ?? null;
        const taskRemoveWorktreeOnClose = detectedTask?.removeWorktreeOnClose ?? null;
        const result = await pullRequestHostPort.taskPullRequestDetect(scope, taskId);
        if (operationsRef.current.get(taskKey(operation)) !== operation) return;
        if (result.outcome === "linked") {
          await refreshTaskData({ workspaceId: operation.workspaceId, repoPath }, taskId);
          if (operationsRef.current.get(taskKey(operation)) !== operation) return;
          await invalidatePullRequestReviewContextQueries(queryClient);
          if (operationsRef.current.get(taskKey(operation)) !== operation) return;
          feedback.show("success", "Pull request linked", {
            description: `PR #${result.pullRequest.number} for ${taskId}.`,
          });
        } else if (result.outcome === "merged") {
          updateOperation(operation, {
            repoPath,
            taskId,
            taskTitle,
            taskRemoveWorktreeOnClose,
            workspaceId: scope.workspaceId,
            pullRequest: result.pullRequest,
            phase: "confirming",
          });
          if (
            activeRepoPathRef.current !== repoPath ||
            activeWorkspaceIdRef.current !== scope.workspaceId
          ) {
            feedback.show("warning", "Merged pull request found", {
              description: `PR #${result.pullRequest.number} for ${taskId}. Switch to ${repoPath} to confirm linking it.`,
            });
          }
        } else {
          feedback.show("warning", "No pull request found", {
            description: `No open pull request found for ${taskId} on ${result.sourceBranch}.`,
          });
        }
      } catch (error) {
        if (operation && operationsRef.current.get(taskKey(operation)) !== operation) return;
        feedback.show("error", "Failed to detect pull request", {
          description: `${taskId} (${activeRepoPath}): ${errorMessage(error)}`,
        });
      } finally {
        if (operation && operationsRef.current.get(taskKey(operation)) === operation) {
          updateOperation(operation, null);
        }
      }
    },
    [
      activeRepoPath,
      activeWorkspaceId,
      feedback,
      pullRequestHostPort,
      queryClient,
      refreshTaskData,
      tasks,
      updateOperation,
    ],
  );

  const cancelLinkMergedPullRequest = useCallback((): void => {
    if (
      !pendingMergedOperation ||
      pendingMergedOperation.repoPath !== activeRepoPathRef.current ||
      pendingMergedOperation.workspaceId !== activeWorkspaceIdRef.current
    ) {
      return;
    }
    const current = operationsRef.current.get(taskKey(pendingMergedOperation));
    if (current?.phase === "confirming") {
      updateOperation(current, null);
    }
  }, [pendingMergedOperation, updateOperation]);

  const linkMergedPullRequest = useCallback(
    async ({ removeWorktree }: CloseTaskOptions): Promise<void> => {
      if (
        !pendingMergedOperation ||
        pendingMergedOperation.repoPath !== activeRepoPathRef.current ||
        pendingMergedOperation.workspaceId !== activeWorkspaceIdRef.current
      ) {
        feedback.show("error", "Merged pull request state expired", {
          description: "Re-run pull request detection and try again.",
        });
        return;
      }

      const current = operationsRef.current.get(taskKey(pendingMergedOperation));
      if (current?.phase !== "confirming") {
        return;
      }
      const { repoPath, taskId, workspaceId, pullRequest } = current;
      const workspace = { workspaceId, repoPath };
      const target = { kind: "task", taskId } as const;
      const refusal = backgroundOperations.admissionError(workspace, target);
      if (refusal) {
        updateOperation(current, { ...current, errorMessage: refusal });
        return;
      }
      const linking: MergedOperation = { ...current, phase: "linking" };
      updateOperation(linking, linking);
      try {
        await backgroundOperations.run(
          {
            workspace,
            target,
            action: "Link merged pull request",
            ...(current.taskTitle && { targetLabel: current.taskTitle }),
          },
          (tracking) =>
            taskChatDraftCleanup.runMutation({
              queryClient,
              repoPath,
              workspaceId,
              taskIds: [taskId],
              mutation: () =>
                pullRequestHostPort.taskPullRequestLinkMerged(
                  workspace,
                  taskId,
                  pullRequest,
                  removeWorktree,
                  tracking,
                ),
            }),
          {
            onSettled: (attempt) => {
              if (removeWorktree) refreshTaskWorktreeAfterOperation(queryClient, feedback, attempt);
            },
          },
        );
      } catch {
        return;
      } finally {
        updateOperation(linking, null);
        void Promise.all([
          refreshTaskData(workspace, taskId),
          invalidatePullRequestReviewContextQueries(queryClient),
        ]).catch((error) =>
          feedback.show("error", "Could not refresh task metadata", {
            description: `${taskId} · ${repoPath}. ${errorMessage(error)}`,
          }),
        );
      }
    },
    [
      backgroundOperations,
      feedback,
      pendingMergedOperation,
      pullRequestHostPort,
      queryClient,
      refreshTaskData,
      taskChatDraftCleanup,
      updateOperation,
    ],
  );

  const unlinkPullRequest = useCallback(
    async (taskId: string): Promise<void> => {
      if (
        activeRepoPath &&
        operationsRef.current.has(
          taskKey({ ...requireWorkspaceRef(activeRepoPath, activeWorkspaceId), taskId }),
        )
      ) {
        return;
      }
      let operation: Operation | null = null;
      try {
        await runTaskMutation({
          run: async (repoPath) => {
            const scope = requireWorkspaceRef(repoPath, activeWorkspaceId);
            operation = { ...scope, taskId, phase: "unlinking" };
            updateOperation(operation, operation);
            await pullRequestHostPort.taskPullRequestUnlink(scope, taskId);
          },
          successTitle: "Pull request unlinked",
          successDescription: taskId,
          failureTitle: "Failed to unlink pull request",
        });
        await invalidatePullRequestReviewContextQueries(queryClient);
      } catch {
        // The mutation runner reports the error.
      } finally {
        if (operation) {
          updateOperation(operation, null);
        }
      }
    },
    [
      activeRepoPath,
      activeWorkspaceId,
      pullRequestHostPort,
      queryClient,
      runTaskMutation,
      updateOperation,
    ],
  );

  return {
    detectingPullRequestTaskIds,
    linkingMergedPullRequestTaskId,
    unlinkingPullRequestTaskIds,
    pendingMergedPullRequest,
    syncPullRequests,
    linkMergedPullRequest,
    cancelLinkMergedPullRequest,
    unlinkPullRequest,
  };
}

type TaskKey = {
  workspaceId: string;
  repoPath: string;
  taskId: string;
};

type WorkspaceTask = TaskKey;

type MergedOperation = WorkspaceTask &
  PendingMergedPullRequest & {
    phase: "confirming" | "linking";
  };

type Operation = (WorkspaceTask & { phase: "detecting" | "unlinking" }) | MergedOperation;

function taskKey({ workspaceId, repoPath, taskId }: TaskKey): string {
  return JSON.stringify([workspaceId, repoPath, taskId]);
}
