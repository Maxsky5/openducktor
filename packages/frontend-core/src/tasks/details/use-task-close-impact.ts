import type {
  TaskMergeStatus,
  TaskMergeStatusSnapshot,
  TaskWorktreeCleanupImpact,
  TerminalListResponse,
} from "@openducktor/contracts";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { errorMessage } from "../../lib/errors";
import { useMinimumLoader } from "../../lib/use-minimum-loader";
import { workspaceTaskMergeStatusQueryOptions } from "../../queries/task-merge-status";
import { taskWorktreeCleanupImpactQueryOptions } from "../../queries/task-worktree-cleanup-impact";
import { terminalListByFilterQueryOptions } from "../../queries/terminals";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useEarlyDialogContent } from "../../queries/early-dialog-read";
import { earlyCloseReads } from "../workflow/task-dialog-reads";
import { useCallback, useState } from "react";
import { useActiveWorkspaceContext } from "../../app-state/app-state-contexts";
import { taskRunnerId } from "../../workspaces/workspace-runner";
import { useGlobalRemoveWorktreeOnClose } from "../../queries/use-global-remove-worktree-on-close";
import { type TaskStopImpactState, useTaskStopImpact } from "../../queries/use-task-stop-impact";
import {
  describeTaskMergeStatus,
  findTaskMergeStatus,
  type TaskMergeStatusView,
} from "../presentation/task-merge-status";
import { runningTerminalCount } from "./task-cleanup-impact-model";
import {
  hasWorktreeOwnerReadResult,
  isWorktreeOwnerReadBlocking,
  isWorktreeOwnerRemovalRefused,
} from "./task-worktree-owner-copy";
import {
  type TaskWorktreeOwnersRead,
  useTaskWorktreeOwners,
} from "../../queries/use-task-worktree-owners";
import { settingsReadErrorMessage } from "./task-close-copy";
import { stopImpactReadErrorMessage } from "./task-confirm-copy";

/**
 * The state of every read that blocks one confirmation. Each confirmation keeps one such state,
 * so one check decides whether Confirm works and one row shows a failed read.
 */
export type TaskReadState = {
  isLoading: boolean;
  /** The failure of a read that blocks Confirm. */
  error: string | null;
  /** Runs again every read that blocks Confirm. */
  retry: () => void;
};

/** What a worktree removal shows about the task worktree. */
export type TaskWorktreeImpact = TaskReadState & {
  /** Each read has its first result or error. A later read keeps the shown values. */
  isReady: boolean;
  /** The existing worktrees that a cleanup removes. */
  worktreePaths: string[];
  branchNames: string[];
  /** The files that a removal loses. It includes `leftoverFileCount`. */
  uncommittedFileCount: number;
  /** The files in task folders that Git no longer tracks. */
  leftoverFileCount: number;
  terminalCount: number;
  /** The others that need a removed worktree. A choice that keeps the worktree reads none. */
  worktreeOwners: TaskWorktreeOwnersRead;
  /**
   * The reads that a choice to keep the worktree needs. The cleanup preview names the removed
   * worktrees and branches, so only a removal waits for it.
   */
  keepWorktreeRead: TaskReadState;
};

/** The task of a confirmation. Its terminals run on its runner. */
type ImpactTask = Pick<TaskCard, "id" | "runnerId">;

/** What a close confirmation shows about the task, its worktree, and its merge status. */
export type TaskCloseImpact = TaskWorktreeImpact & {
  taskId: string;
  taskTitle: string;
  /** Null for a task that merge detection does not check. */
  mergeStatus: TaskMergeStatusView | null;
  activeSessionCount: number | null;
};

/** The reads of the approval modal: its close view and its merge views use the same reads. */
export type TaskApprovalImpact = { close: TaskCloseImpact; worktree: TaskWorktreeImpact };

/**
 * A confirmation shows one loader until each read has its first result and the default cleanup
 * choice is known. Its content then shows at once, and no part of it moves as the reads end.
 */
export const useTaskCloseReadsPending = (
  impact: Pick<TaskWorktreeImpact, "isReady">,
  removeWorktree: boolean | null,
): boolean => {
  const settings = useGlobalRemoveWorktreeOnClose();
  return !impact.isReady || (removeWorktree === null && settings.isPending);
};

/** The loader of a close confirmation: it shows while the reads run, and at least 500 ms. */
export const useTaskCloseLoader = (
  impact: Pick<TaskWorktreeImpact, "isReady">,
  removeWorktree: boolean | null,
): boolean => useMinimumLoader(useTaskCloseReadsPending(impact, removeWorktree));

/** The reads are pending or one failed, so the confirmation cannot run yet. */
const isReadBlocked = (read: TaskReadState): boolean => read.isLoading || read.error !== null;

/** What a close confirmation can do with its cleanup choice. */
export type CloseChoiceState = {
  /**
   * Confirm waits: the choice loads, a read that the choice needs runs or failed, or another
   * workspace, task, or chat needs a worktree that the choice removes.
   */
  blocked: boolean;
  /** The choice waits only for reads that run behind the shown content. */
  isRefreshing: boolean;
  /** The reads that the choice waits for, so a confirmation shows only their errors. */
  read: TaskReadState;
};

/**
 * The one rule of a cleanup choice. A choice that removes the worktree waits for every read and
 * for the others that need the worktree. A choice that keeps it waits only for its own reads.
 */
export const closeChoiceState = (
  impact: TaskReadState & Pick<TaskWorktreeImpact, "worktreeOwners" | "keepWorktreeRead">,
  removeWorktree: boolean | null,
): CloseChoiceState => {
  if (removeWorktree === false)
    return {
      blocked: isReadBlocked(impact.keepWorktreeRead),
      isRefreshing: impact.keepWorktreeRead.isLoading && impact.keepWorktreeRead.error === null,
      read: impact.keepWorktreeRead,
    };
  return {
    blocked: removeWorktree === null || isWorktreeRemovalBlocked(impact),
    isRefreshing:
      removeWorktree !== null &&
      (impact.isLoading || impact.worktreeOwners.isLoading) &&
      impact.error === null &&
      !isWorktreeOwnerRemovalRefused(impact.worktreeOwners),
    read: impact,
  };
};

/** A worktree removal waits for its reads and until no other owner needs the worktree. */
export const isWorktreeRemovalBlocked = (
  impact: TaskReadState & Pick<TaskWorktreeImpact, "worktreeOwners">,
): boolean => isReadBlocked(impact) || isWorktreeOwnerReadBlocking(impact.worktreeOwners);

/**
 * The worktree reads of one confirmation. A confirmation enables them only while it shows. They
 * have a zero stale time, so each opening reads current data before Confirm works.
 */
export const useTaskWorktreeImpact = ({
  task,
  enabled,
  readsOwners,
}: {
  task: ImpactTask;
  enabled: boolean;
  /** Only a confirmation reads the others that need the worktree. */
  readsOwners: boolean;
}): TaskWorktreeImpact => {
  const { impact } = useTaskWorktreeReads(task, enabled);
  const worktreeOwners = useTaskWorktreeOwners({
    taskIds: [task.id],
    preview: { operation: "remove_worktree" },
    enabled: enabled && readsOwners,
  });
  return withOwnerRead(impact, worktreeOwners, enabled && readsOwners);
};

/** The worktree, session, and merge status reads of one close confirmation, as above. */
export const useTaskCloseImpact = ({
  keepWorktreeNeedsAllReads = false,
  ...args
}: {
  task: Pick<TaskCard, "id" | "title" | "runnerId">;
  enabled: boolean;
  /**
   * True when the close checks the task branches for each cleanup choice, such as the link of a
   * merged pull request. A choice that keeps the worktree then also waits for every read.
   */
  keepWorktreeNeedsAllReads?: boolean;
}): TaskCloseImpact => {
  const { close } = useTaskApprovalImpact(args);
  if (!keepWorktreeNeedsAllReads) return close;
  const { isLoading, error, retry } = close;
  return { ...close, keepWorktreeRead: { isLoading, error, retry } };
};

/**
 * The reads of the approval modal. One set of reads serves its close and its merge views, so a
 * change of view reads nothing again.
 */
export function useTaskApprovalImpact({
  task,
  enabled,
}: {
  task: Pick<TaskCard, "id" | "title" | "runnerId">;
  enabled: boolean;
}): TaskApprovalImpact {
  const { scope, ...worktree } = useTaskWorktreeReads(task, enabled);
  // The owners read with the other reads, so a change of the cleanup choice or of the approval
  // mode shows them at once. Only a choice that removes the worktree uses them.
  const owners = useTaskWorktreeOwners({
    taskIds: [task.id],
    preview: { operation: "close" },
    enabled,
  });
  const mergeStatus = useQuery(workspaceTaskMergeStatusQueryOptions(scope));
  const stop = useTaskStopImpact({
    taskIds: [task.id],
    preview: { operation: "close" },
    enabled,
  });
  const current = approvalImpactOf(task, enabled, { worktree, owners, mergeStatus, stop });
  const queryClient = useQueryClient();
  const { activeWorkspace } = useActiveWorkspaceContext();
  const early = useEarlyDialogContent(enabled, current.close.isLoading || owners.isLoading, () =>
    earlyCloseReads(queryClient, activeWorkspace, task),
  );
  if (!early) return current;
  return approvalImpactOf(task, enabled, {
    worktree: worktreeReadsOf(early.cleanup, early.terminals, EARLY_READ),
    owners: early.owners,
    mergeStatus: { data: early.mergeStatus, error: null, status: "success" },
    stop: early.stop,
  });
}

/** The state of early content: it shows, and the choice waits for the reads behind it. */
const EARLY_READ: WorktreeReadState = {
  isLoading: true,
  isReady: true,
  readError: null,
  retry: () => {},
  keepWorktreeRead: { isLoading: true, error: null, retry: () => {} },
};

const approvalImpactOf = (
  task: Pick<TaskCard, "id" | "title">,
  enabled: boolean,
  reads: {
    worktree: ReturnType<typeof worktreeReadsOf>;
    owners: TaskWorktreeOwnersRead;
    mergeStatus: Pick<UseQueryResult<TaskMergeStatusSnapshot>, "data" | "error" | "status">;
    stop: TaskStopImpactState;
  },
): TaskApprovalImpact => {
  const { mergeStatus, stop } = reads;
  const { mergeCandidate, branchOid } = reads.worktree;
  const impact = withOwnerRead(reads.worktree.impact, reads.owners, enabled);
  const stopError = stop.error === null ? null : stopImpactReadErrorMessage(stop.error);
  const mergeStatusView = mergeStatusViewOf(
    findTaskMergeStatus(mergeStatus.data, task.id),
    mergeStatus.error,
    branchOid,
  );
  const stopReady = stop.stoppableSessionCount !== null || stop.error !== null;
  const keepWorktreeRead = impact.keepWorktreeRead;
  return {
    worktree: impact,
    close: {
      ...impact,
      taskId: task.id,
      taskTitle: task.title,
      mergeStatus: mergeCandidate ? mergeStatusView : null,
      activeSessionCount: stop.stoppableSessionCount,
      // The session read blocks the close too, so it shares the read state of the worktree reads.
      isLoading: impact.isLoading || stop.isLoading,
      isReady:
        impact.isReady &&
        (!enabled || (stopReady && (!mergeCandidate || mergeStatus.status !== "pending"))),
      error: impact.error ?? stopError,
      retry: () => {
        impact.retry();
        stop.retry();
      },
      // A close that keeps the worktree still stops the sessions of the task.
      keepWorktreeRead: {
        isLoading: keepWorktreeRead.isLoading || stop.isLoading,
        error: keepWorktreeRead.error ?? stopError,
        retry: () => {
          keepWorktreeRead.retry();
          stop.retry();
        },
      },
    },
  };
};

/**
 * The failed read of the global setting that the cleanup choice starts from, or null. Only a
 * choice that still waits for the setting shows it.
 */
export const useRemoveWorktreeSettingsRead = (
  removeWorktree: boolean | null,
): TaskReadState | null => {
  const settings = useGlobalRemoveWorktreeOnClose();
  if (removeWorktree !== null || !settings.error) return null;
  return {
    isLoading: settings.isFetching,
    error: settingsReadErrorMessage(errorMessage(settings.error)),
    retry: () => {
      void settings.refetch();
    },
  };
};

/**
 * The cleanup choice that a close starts with: the task value, else the global setting. Null while
 * a task without its own value waits for the global setting.
 */
const useDefaultRemoveWorktree = (
  taskRemoveWorktreeOnClose: TaskCard["removeWorktreeOnClose"],
): boolean | null => {
  const globalRemoveWorktreeOnClose = useGlobalRemoveWorktreeOnClose().data;
  return taskRemoveWorktreeOnClose ?? globalRemoveWorktreeOnClose ?? null;
};

/** The cleanup choice of one close. It starts from the default until the user changes it. */
export const useTaskCloseChoice = (
  taskRemoveWorktreeOnClose: TaskCard["removeWorktreeOnClose"],
) => {
  const [choice, setChoice] = useState<boolean | null>(null);
  const defaultRemoveWorktree = useDefaultRemoveWorktree(taskRemoveWorktreeOnClose);
  return {
    /** Null while the default choice loads. */
    removeWorktree: choice ?? defaultRemoveWorktree,
    onRemoveWorktreeChange: setChoice,
    /** A choice applies to one close only. The next close starts from the default again. */
    resetChoice: useCallback(() => setChoice(null), []),
  };
};

const useTaskWorktreeReads = (task: ImpactTask, enabled: boolean) => {
  const { activeWorkspace } = useActiveWorkspaceContext();
  const taskId = task.id;
  const scope = activeWorkspace ? { workspaceId: activeWorkspace.workspaceId } : null;
  const target = enabled && scope !== null ? { ...scope, taskId } : null;
  // A closing confirmation keeps the data that it shows, so its exit shows no change. A new
  // opening reads again, and the old data counts as no data until the new read ends.
  const cleanupQuery = useQuery({
    ...taskWorktreeCleanupImpactQueryOptions(target),
    placeholderData: keepPreviousData,
  });
  const terminalQuery = useQuery({
    ...terminalListByFilterQueryOptions({
      runnerId: taskRunnerId(task, activeWorkspace),
      filter: target ? { kind: "task", workspaceId: target.workspaceId, taskId } : null,
    }),
    placeholderData: keepPreviousData,
  });
  const reads = worktreeReadsOf(cleanupQuery.data, terminalQuery.data, {
    isLoading: enabled && (isReading(cleanupQuery) || isReading(terminalQuery)),
    isReady: !enabled || (hasCurrentData(cleanupQuery) && hasCurrentData(terminalQuery)),
    readError: cleanupQuery.error ?? terminalQuery.error,
    retry: () => {
      void cleanupQuery.refetch();
      void terminalQuery.refetch();
    },
    keepWorktreeRead: {
      isLoading: enabled && isReading(terminalQuery),
      error: terminalQuery.error ? errorMessage(terminalQuery.error) : null,
      retry: () => {
        void terminalQuery.refetch();
      },
    },
  });
  return { scope, ...reads };
};

const worktreeReadsOf = (
  cleanup: TaskWorktreeCleanupImpact | undefined,
  terminals: TerminalListResponse | undefined,
  read: WorktreeReadState,
) => ({
  mergeCandidate: cleanup?.mergeCandidate === true,
  branchOid: cleanup?.branchOid ?? null,
  impact: worktreeImpactOf(cleanup, terminals, read),
});

type WorktreeReadState = {
  isLoading: boolean;
  isReady: boolean;
  readError: Error | null;
  retry: () => void;
  keepWorktreeRead: TaskReadState;
};

/** A confirmation shows its content when the owner read also has its first result. */
const withOwnerRead = (
  impact: Omit<TaskWorktreeImpact, "worktreeOwners">,
  worktreeOwners: TaskWorktreeOwnersRead,
  readsOwners: boolean,
): TaskWorktreeImpact => ({
  ...impact,
  worktreeOwners,
  isReady: impact.isReady && (!readsOwners || hasWorktreeOwnerReadResult(worktreeOwners)),
});

const worktreeImpactOf = (
  cleanup: TaskWorktreeCleanupImpact | undefined,
  terminals: TerminalListResponse | undefined,
  read: WorktreeReadState,
): Omit<TaskWorktreeImpact, "worktreeOwners"> => ({
  worktreePaths: cleanup?.worktreePaths ?? [],
  branchNames: cleanup?.branchNames ?? [],
  uncommittedFileCount: cleanup?.uncommittedFileCount ?? 0,
  leftoverFileCount: cleanup?.leftoverFileCount ?? 0,
  terminalCount: runningTerminalCount(terminals),
  isLoading: read.isLoading,
  isReady: read.isReady,
  error: read.readError ? errorMessage(read.readError) : null,
  retry: read.retry,
  keepWorktreeRead: read.keepWorktreeRead,
});

/**
 * A read with cached data can still run, or wait for the host connection. A confirmation waits until
 * it ends.
 */
const isReading = (query: Pick<UseQueryResult, "isPending" | "fetchStatus">): boolean =>
  query.isPending || query.fetchStatus !== "idle";

/** The read has its own result or error, not the data of an earlier opening. */
const hasCurrentData = (query: { status: string; isPlaceholderData: boolean }): boolean =>
  query.status !== "pending" && !query.isPlaceholderData;

/** The merge status that a close shows for the current branch tip. */
const mergeStatusViewOf = (
  mergeStatus: TaskMergeStatus | undefined,
  readError: Error | null,
  branchOid: string | null,
): TaskMergeStatusView => {
  // A failed merge status read shows in place of the status. It does not block the close.
  if (readError) {
    return { kind: "failed", text: `Unable to read the merge status: ${errorMessage(readError)}` };
  }
  const view = describeTaskMergeStatus(mergeStatus);
  const result = mergeStatus?.result;
  // A result applies to the branch tip that it checked. A new commit needs a new check.
  const branchMoved =
    result !== undefined && result.kind !== "not_checked" && result.branchOid !== branchOid;
  if (!branchMoved) return view;
  if (view.kind === "failed") {
    // The failure stays visible. Its last successful result belongs to an older branch tip.
    const detail = `${view.detail ?? ""} The task branch changed after that check.`;
    return { ...view, detail: detail.trim() };
  }
  return {
    kind: "not_checked",
    text: "The task branch changed after the last check. Merge status not checked yet.",
  };
};
