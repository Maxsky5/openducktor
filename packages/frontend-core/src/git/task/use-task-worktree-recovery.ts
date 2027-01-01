import {
  TASK_CLOSED_STATE,
  TASK_WORKTREE_RESTORE_CAPABILITY,
  type TaskCard,
  type TaskWorktreeRestoreSource,
} from "@openducktor/contracts";
import { useIsFetching, useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMountedRef } from "../../lib/use-mounted-ref";
import { refreshTaskWorktree } from "../../tasks/operations/task-worktree-settlement";
import { useClientConnection } from "../../connection/client-connection-react";
import { useHostCapability } from "../../connection/use-host-capability";
import {
  taskWorktreeQueryKeys,
  taskWorktreeRecoveryQueryOptions,
} from "../../queries/build-runtime";

export type TaskWorktreeIssue = {
  workspaceId: string;
  taskId: string;
  issue: "missing" | Error;
};

export type SessionWorktreeIssue = "checking" | TaskWorktreeIssue["issue"] | undefined;

export function useWorktreeIssue(
  workspaceId: string | null | undefined,
  taskId: string | null | undefined,
  issue: SessionWorktreeIssue,
): TaskWorktreeIssue | null {
  return useMemo(
    () =>
      workspaceId && taskId && issue && issue !== "checking"
        ? { workspaceId, taskId, issue }
        : null,
    [workspaceId, taskId, issue],
  );
}

/** A saved directory identifies the conversation even after the folder disappears. */
export function useTaskSessionWorktree(
  workspaceId: string | null,
  task: Pick<TaskCard, "id" | "status" | "runnerId"> | null,
  active: boolean,
  sessionDirectory?: string,
): SessionWorktreeIssue {
  const supported = useHostCapability(TASK_WORKTREE_RESTORE_CAPABILITY);
  const check = Boolean(
    supported && workspaceId && task?.runnerId && task.status !== TASK_CLOSED_STATE,
  );
  const query = useQuery({
    ...taskWorktreeRecoveryQueryOptions({
      workspaceId: workspaceId ?? "disabled",
      taskId: task?.id ?? "",
      sessionDirectory,
    }),
    enabled: active && check,
  });
  const [lastError, setLastError] = useState<Error | null>(null);
  if (!check) return;
  // The folder can disappear outside the app while a saved path is in the cache. A folder that was
  // missing stays missing during the new check, so its notice does not blink.
  if (!query.isFetchedAfterMount) return query.data ? "missing" : "checking";
  if (query.error) {
    if (lastError !== query.error) setLastError(query.error);
    return query.error;
  }
  // A retry clears the query error before it knows whether the folder exists.
  if (query.isPending) return lastError ?? "checking";
  if (query.data) return "missing";
}

/** The question of a restore that one task branch does not settle. */
export type WorktreeBranchChoice = {
  /** Several task branches, or only the target branch when no task branch remains. */
  sources: readonly TaskWorktreeRestoreSource[];
  /** Null cancels the restore. */
  answer: (source: TaskWorktreeRestoreSource | null) => void;
};

/**
 * Restores a task worktree from its only task branch. With several task branches, or with none, it
 * asks first. It resolves the restored branch, or null when the user cancels.
 */
export function useWorktreeRestorer() {
  const {
    host: { client },
    queryClient,
  } = useClientConnection();
  const [choice, setChoice] = useState<WorktreeBranchChoice | null>(null);
  const pending = useRef<WorktreeBranchChoice["answer"] | null>(null);
  const mounted = useMountedRef();
  useEffect(() => () => pending.current?.(null), []);

  const ask = useCallback(
    (sources: readonly TaskWorktreeRestoreSource[]) =>
      new Promise<TaskWorktreeRestoreSource | null>((resolve) => {
        const answer: WorktreeBranchChoice["answer"] = (source) => {
          pending.current = null;
          setChoice(null);
          resolve(source);
        };
        pending.current = answer;
        setChoice({ sources, answer });
      }),
    [],
  );
  const restore = useCallback(
    async (workspaceId: string, taskId: string): Promise<TaskWorktreeRestoreSource | null> => {
      const options = await client.taskWorktreeRestoreOptions({ workspaceId }, taskId);
      const sources = options.filter((option) => option.kind !== "unavailable");
      const [first] = sources;
      if (!first) {
        // The first line of the Git output names the cause. The rest is general advice.
        const failures = options.flatMap((option) =>
          option.kind === "unavailable"
            ? `Cannot check ${option.remote}. ${option.message.split("\n", 1)[0]}`
            : [],
        );
        throw new Error(failures.join("\n"));
      }
      const isSettled = sources.length === 1 && first.kind !== "target";
      // Nobody can answer after the user left, so the next click asks again.
      const source = isSettled ? first : mounted.current ? await ask(sources) : null;
      if (!source) return null;
      try {
        await client.taskWorktreeRestore({ workspaceId, taskId, source });
        // The refresh skips the chats that are not on screen, so their notice would show again.
        queryClient.setQueriesData(
          { queryKey: taskWorktreeQueryKeys.recovery({ workspaceId, taskId }) },
          false,
        );
      } finally {
        // A failed setup can leave the folder in place.
        await refreshTaskWorktree(queryClient, { workspaceId }, taskId);
      }
      return source;
    },
    [ask, client, mounted, queryClient],
  );
  return { restore, choice };
}

/** The notice of a chat whose task worktree is missing or cannot be checked, for both clients. */
export type WorktreeNotice = {
  kind: "restore" | "check";
  title: string;
  detail: string;
  actionLabel: string;
  isPending: boolean;
  error: string | null;
  onAction: () => void;
  choice: WorktreeBranchChoice | null;
};

export function useWorktreeNotice({
  workspaceId,
  taskId,
  issue,
}: TaskWorktreeIssue): WorktreeNotice {
  const { queryClient, feedback } = useClientConnection();
  const { restore, choice } = useWorktreeRestorer();
  const recoveryKey = taskWorktreeQueryKeys.recovery({ workspaceId, taskId });
  const isChecking = useIsFetching({ queryKey: recoveryKey }) > 0;
  const mutationKey = ["task-worktree-restore", workspaceId, taskId];
  // The shared state keeps the progress and the failure when the user leaves the chat.
  const last = useMutationState({
    filters: { mutationKey },
    select: ({ state }) => state,
  }).at(-1);
  // `restore` refreshes the worktree, Git and terminal queries before it settles.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const { mutate } = useMutation({
    mutationKey,
    mutationFn: () => restore(workspaceId, taskId),
    onError: (error) => {
      const isMissing = queryClient
        .getQueriesData<boolean>({ queryKey: recoveryKey, type: "active" })
        .some(([, missing]) => missing);
      // Without its notice on screen, the failure needs another place.
      if (!isMissing)
        feedback.show("error", "Could not restore the worktree", { description: error.message });
    },
  });
  if (issue !== "missing")
    return {
      kind: "check",
      title: "Cannot check the worktree",
      detail: issue.message,
      actionLabel: "Check again",
      isPending: isChecking,
      error: null,
      onAction: () =>
        void queryClient.refetchQueries(
          { queryKey: recoveryKey, type: "active" },
          { cancelRefetch: false },
        ),
      choice: null,
    };
  const isPending = last?.status === "pending";
  return {
    kind: "restore",
    title: "Worktree missing",
    detail: "Restore it to continue this task.",
    actionLabel: "Restore",
    isPending,
    error: last?.error?.message ?? null,
    onAction: () => mutate(),
    choice,
  };
}

export const restoreSourceKey = ({ kind, remote, branch }: TaskWorktreeRestoreSource): string =>
  JSON.stringify([kind, remote, branch]);

export const restoreSourceName = ({ remote, branch }: TaskWorktreeRestoreSource): string =>
  remote ? `${remote}/${branch}` : branch;

/** The words of the branch question that both clients show. */
export function worktreeChoiceCopy([first]: readonly TaskWorktreeRestoreSource[]) {
  if (first?.kind === "target") {
    const target = restoreSourceName(first);
    return {
      kind: "new_branch" as const,
      title: "Start new branch",
      description: `The task branch is gone. A new one starts from ${target}.`,
      warning: `Work that is not in ${target} cannot be recovered.`,
      confirmLabel: "New branch",
    };
  }
  return {
    kind: "restore" as const,
    title: "Restore worktree",
    description: "This task has several branches. Select one.",
    warning: null,
    confirmLabel: "Restore",
  };
}
