import { TASK_CLOSED_STATE } from "@openducktor/contracts";
import type {
  AgentSessionRecord,
  RepoConfig,
  TaskWorktreeOwnersOperation,
} from "@openducktor/contracts";
import type { RemovedWorktree } from "@openducktor/contracts/runner-link";
import type { TaskWorkflow } from "@openducktor/workflows";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import type { TaskRecord } from "../../../ports/task-repository-ports";
import type { TaskWorktreeService } from "../worktrees/task-worktree-service";
import { cleanupSessionDirectories, taskCleanupRoles } from "./task-cleanup-roles";

export type RemovedWorktreeOperation = Exclude<TaskWorktreeOwnersOperation, "reset_implementation">;

export type RemovedWorktreeTarget = {
  task: TaskRecord;
  taskId: string;
  sessions: AgentSessionRecord[];
  workflow: TaskWorkflow;
};

type RemovedWorktreeDependencies = {
  taskCleanup: Pick<TaskCleanupPort, "previewRemovedWorktrees">;
  taskWorktreeService: TaskWorktreeService | undefined;
};

const sessionDirectories = (sessions: readonly AgentSessionRecord[]) =>
  sessions.map(({ workingDirectory }) => workingDirectory);

// Keep these path lists in step with Close, Delete, Reset Task, and Remove worktree.
/**
 * Lists the worktrees that a task operation removes, with whether each one exists. The runner of
 * the checkout resolves the task worktrees and reads them in one call.
 */
export const collectRemovedWorktrees = (
  { taskCleanup, taskWorktreeService }: RemovedWorktreeDependencies,
  operation: RemovedWorktreeOperation,
  repoConfig: Pick<RepoConfig, "workspaceId">,
  repoPath: string,
  targets: RemovedWorktreeTarget[],
) =>
  Effect.gen(function* () {
    const { workspaceId } = repoConfig;
    const managed = ({ taskId, sessions, workflow }: RemovedWorktreeTarget) => ({
      taskId,
      sessionDirectories: cleanupSessionDirectories(sessions, taskCleanupRoles(workflow, sessions)),
    });
    if (operation === "delete" || operation === "reset_task") {
      return yield* taskCleanup.previewRemovedWorktrees({
        workspaceId,
        repoPath,
        removal: { kind: operation, tasks: targets.map(managed) },
      });
    }
    // Close returns early for a closed task, so it removes nothing there. Remove worktree runs
    // only for a closed task, and removes the same worktrees as a close.
    const closed = operation === "remove_worktree";
    const tasks = targets
      .filter(({ task }) => closed || task.status !== TASK_CLOSED_STATE)
      .map(({ task, sessions }) => ({
        taskId: task.id,
        readTaskWorktree: taskWorktreeService !== undefined,
        sessionDirectories: sessionDirectories(sessions),
      }));
    return yield* taskCleanup.previewRemovedWorktrees({
      workspaceId,
      repoPath,
      removal: { kind: "close", tasks },
    });
  });

/** The paths of the worktrees that a task operation removes. */
export const collectRemovedWorktreePaths = (...args: Parameters<typeof collectRemovedWorktrees>) =>
  collectRemovedWorktrees(...args).pipe(
    Effect.map((worktrees) => worktrees.map(({ path }) => path)),
  );

/**
 * Counts the existing task worktrees of a cleanup. A worktree that the workflow or the user
 * already removed does not count.
 */
export const countExistingWorktrees = (worktrees: readonly RemovedWorktree[]): number =>
  new Set(
    worktrees.filter(({ exists }) => exists).map(({ path }) => normalizePathForComparison(path)),
  ).size;
