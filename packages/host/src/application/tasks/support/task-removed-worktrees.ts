import type { CreateTaskServiceInput } from "../task-service";
import { taskCleanupRunner } from "../worktrees/task-placement";
import { TASK_CLOSED_STATE } from "@openducktor/contracts";
import type {
  AgentSessionRecord,
  RepoConfig,
  TaskWorktreeOwnersOperation,
  WorkspaceRef,
} from "@openducktor/contracts";
import type { RemovedWorktree } from "@openducktor/contracts/runner-link";
import type { TaskWorkflow } from "@openducktor/workflows";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import type { GitPort } from "../../../ports/git-port";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import type { TaskRecord } from "../../../ports/task-repository-ports";
import type { TaskWorktreeService } from "../worktrees/task-worktree-service";
import { canonicalCheckoutPath } from "./canonical-checkout-path";
import { implementationResetSessions, previewResetRoles } from "./implementation-reset-targets";
import {
  requireDependencies,
  requireTaskStopImpactDependencies,
} from "./required-task-dependencies";
import { cleanupSessionDirectories, taskCleanupRoles } from "./task-cleanup-roles";

export type RemovedWorktreeOperation = Exclude<TaskWorktreeOwnersOperation, "reset_implementation">;

export type RemovedWorktreeTarget = {
  task: TaskRecord;
  taskId: string;
  sessions: AgentSessionRecord[];
  workflow: TaskWorkflow;
};

/** Read the paths on the group's runner. A preview needs no shared settings file. */
export const readCleanupCheckout = (
  workspace: WorkspaceRef,
  ...ports: Parameters<typeof requireTaskStopImpactDependencies>
) =>
  Effect.gen(function* () {
    const dependencies = yield* requireDependencies(() =>
      requireTaskStopImpactDependencies(...ports),
    );
    const repoConfig = yield* dependencies.workspaceSettingsService.getLocalRepoConfig(workspace);
    const repoPath = yield* canonicalCheckoutPath(dependencies.gitPort, repoConfig);
    return { repoConfig, repoPath };
  });

export const previewResetSessions = (
  workspaceId: string,
  eventId: string,
  { taskId, workflow, sessions }: RemovedWorktreeTarget,
) =>
  Effect.gen(function* () {
    const roles = yield* previewResetRoles(workflow, taskId, eventId);
    return implementationResetSessions(workspaceId, taskId, roles, sessions);
  });

/** Batch the confirmation reads by saved owner. A path on one machine says nothing about another. */
export const taskCleanupGroups = (
  {
    taskStore,
    taskWorkflows,
    onCheckout,
  }: Pick<CreateTaskServiceInput, "taskStore" | "taskWorkflows" | "onCheckout">,
  { workspaceId, taskIds }: { workspaceId: string; taskIds: readonly string[] },
) =>
  Effect.gen(function* () {
    const groups = new Map<string, RemovedWorktreeTarget[]>();
    for (const taskId of new Set(taskIds)) {
      const key = { workspaceId, taskId };
      const task = yield* taskStore.getTask(key);
      const runnerId = taskCleanupRunner(task);
      if (!runnerId) continue;
      const { agentSessions: sessions } = yield* taskStore.getTaskMetadata(key);
      const group = groups.get(runnerId) ?? [];
      group.push({ task, taskId, sessions, workflow: taskWorkflows.forTask(task) });
      groups.set(runnerId, group);
    }
    return Array.from(groups, ([runnerId, targets]) => ({
      run: onCheckout({ workspaceId, runnerId }),
      targets,
    }));
  });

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
 * Sums the files in the folders that Git no longer tracks. Undefined when Git tracks each folder.
 */
export const sumLeftoverFiles = (removed: readonly RemovedWorktree[]): number | undefined => {
  const counts = removed.flatMap(({ leftoverFileCount }) => leftoverFileCount ?? []);
  return counts.length === 0 ? undefined : counts.reduce((sum, count) => sum + count, 0);
};

/** Reads the paths of the existing worktrees of a cleanup and counts the files that it loses. */
export const readExistingWorktreeChanges = (
  gitPort: Pick<GitPort, "getStatus">,
  removed: readonly RemovedWorktree[],
) =>
  Effect.gen(function* () {
    const existing = removed.filter(({ exists }) => exists);
    const changeCounts = yield* Effect.forEach(
      existing,
      ({ path, leftoverFileCount }) =>
        // Git has no status for a folder that it no longer tracks.
        leftoverFileCount === undefined
          ? gitPort.getStatus(path).pipe(Effect.map((statuses) => statuses.length))
          : Effect.succeed(leftoverFileCount),
      { concurrency: "unbounded" },
    );
    return {
      worktreePaths: existing.map(({ path }) => path),
      uncommittedFileCount: changeCounts.reduce((sum, count) => sum + count, 0),
      leftoverFileCount: sumLeftoverFiles(existing),
    };
  });

/**
 * Counts the existing task worktrees of a cleanup. A worktree that the workflow or the user
 * already removed does not count.
 */
export const countExistingWorktrees = (worktrees: readonly RemovedWorktree[]): number =>
  new Set(
    worktrees.filter(({ exists }) => exists).map(({ path }) => normalizePathForComparison(path)),
  ).size;
