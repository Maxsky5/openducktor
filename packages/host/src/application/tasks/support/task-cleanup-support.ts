import {
  addBackgroundStepDetail,
  backgroundStep,
  updateBackgroundOperation,
} from "../../operation-progress/background-operation-progress";
import { reportPartialTerminalCleanup } from "../../terminals/terminal-cleanup-progress";
import { Effect } from "effect";
import { errorMessage, HostDependencyError, HostOperationError } from "../../../effect/host-errors";
import type { GitPort } from "../../../ports/git-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import type { WorktreeFilePort } from "../../../ports/worktree-file-port";
import {
  type BrowserOwnerCleanupPort,
  closeOwnerBrowserTabs,
} from "../../browser/browser-owner-cleanup";
import {
  type RemoveWorktreeAndFilesystemPathDependencies,
  type RemoveWorktreeAndFilesystemPathInput,
  removeWorktreeAndFilesystemPath,
} from "../../git/worktree-removal";
import type { TaskTerminalCleanupPort } from "../task-service";
import { type TaskCleanupOperation, type TaskCleanupProgressState } from "./task-cleanup-progress";
import type { OwnerCheckedWorktreePaths } from "./task-worktree-owner-guard";
import { type BeforeWorktreeRemovalScript, runBeforeWorktreeRemovalScript } from "./workflow-hooks";
import {
  deleteTaskBranchInGit,
  type DeletedTaskBranch,
  type TaskBranchDeletePorts,
} from "./task-branch-claims";
import type { TaskSessionRecords } from "./task-cleanup-worktree-paths";

type TaskWorktreeCleanupOperation = TaskCleanupOperation;

const requireTaskCleanupWorktreeFiles = (
  worktreeFiles: WorktreeFilePort | undefined,
  operation: TaskWorktreeCleanupOperation,
): Effect.Effect<WorktreeFilePort, HostDependencyError> => {
  if (!worktreeFiles) {
    return Effect.fail(
      new HostDependencyError({
        dependency: "task dependency",
        message: `Worktree file port is required for ${operation}.`,
      }),
    );
  }

  return Effect.succeed(worktreeFiles);
};

export const runTaskRuntimeCleanup = ({
  progress,
  repoPath,
  workspaceId,
  taskIds,
  terminalService,
}: {
  progress: TaskCleanupProgressState;
  repoPath: string;
  workspaceId: string;
  taskIds: string[];
  terminalService: TaskTerminalCleanupPort;
}) =>
  Effect.gen(function* () {
    const terminalResult = yield* backgroundStep(
      { id: "terminals", label: "Stop task terminals" },
      terminalService
        .acquireTaskCleanup({
          workspaceId,
          repoPath,
          taskIds,
        })
        .pipe(Effect.tapError(reportPartialTerminalCleanup)),
      ({ closedTerminalIds }) => closedTerminalIds.length > 0 && { details: closedTerminalIds },
    );
    if (terminalResult.closedTerminalIds.length > 0)
      progress.completedSteps.push(
        `terminated task terminals: ${terminalResult.closedTerminalIds.join(", ")}`,
      );
  });

/** Reads the agent sessions of each task, in task order. */
export const readTaskSessionRecords = (
  taskStore: Pick<TaskStorePort, "getTaskMetadata">,
  repoPath: string,
  taskIds: readonly string[],
  workspaceId: string,
) =>
  Effect.forEach(taskIds, (taskId) =>
    taskStore.getTaskMetadata({ workspaceId, repoPath, taskId }).pipe(
      Effect.map((metadata): TaskSessionRecords => ({
        taskId,
        sessions: metadata.agentSessions,
      })),
    ),
  );

/** Closes the browser tabs of the deleted tasks before the task store deletes them. */
export const runTaskBrowserTabCleanup = ({
  browserTabs,
  progress,
  taskIds,
  workspaceId,
}: {
  browserTabs: BrowserOwnerCleanupPort | undefined;
  progress: TaskCleanupProgressState;
  taskIds: readonly string[];
  workspaceId: string;
}) =>
  Effect.gen(function* () {
    if (!browserTabs) {
      return yield* new HostDependencyError({
        dependency: "BrowserService",
        operation: "task_delete",
        message: "The browser service is required for task_delete.",
      });
    }
    const closedTabs = yield* backgroundStep(
      { id: "browser-tabs", label: "Close task browser tabs" },
      closeOwnerBrowserTabs(
        browserTabs,
        taskIds.map((taskId) => ({ kind: "task", workspaceId, taskId })),
        "task_delete.browser_tabs",
      ),
      (closed) => closed && {},
    );
    if (closedTabs) progress.completedSteps.push("closed task browser tabs");
  });

/**
 * Removes one task worktree. Each task cleanup removes a worktree here, so the before worktree
 * removal script runs in every existing worktree right before its removal. A failed command keeps
 * the worktree and fails the cleanup.
 */
export const removeTaskWorktree = (
  dependencies: RemoveWorktreeAndFilesystemPathDependencies & {
    beforeWorktreeRemoval: BeforeWorktreeRemovalScript;
  },
  input: RemoveWorktreeAndFilesystemPathInput,
) =>
  Effect.gen(function* () {
    const worktreePath = dependencies.worktreeFiles.resolveWorktreePath(
      input.repoPath,
      input.worktreePath,
    );
    if (yield* dependencies.settingsConfig.pathExists(worktreePath)) {
      yield* runBeforeWorktreeRemovalScript(dependencies.beforeWorktreeRemoval, worktreePath);
    }
    return yield* removeWorktreeAndFilesystemPath(dependencies, input);
  });

export const runTaskLocalCleanup = ({
  beforeWorktreeRemoval,
  branchNames,
  gitPort,
  managedWorktreeBasePath,
  progress,
  repoPath,
  workspaceId,
  settingsConfig,
  taskIds,
  terminalService,
  worktreeCleanupOperation,
  worktreeFiles,
  worktreePaths,
  forceWorktreeRemoval = true,
  onBranchDeleted,
  taskStore,
}: {
  /** Runs in each existing worktree right before its removal. */
  beforeWorktreeRemoval: BeforeWorktreeRemovalScript;
  branchNames: string[];
  gitPort: GitPort;
  managedWorktreeBasePath: string;
  progress: TaskCleanupProgressState;
  repoPath: string;
  workspaceId: string;
  settingsConfig: SettingsConfigPort;
  taskIds: string[];
  terminalService: TaskTerminalCleanupPort | undefined;
  worktreeCleanupOperation: TaskWorktreeCleanupOperation;
  worktreeFiles: WorktreeFilePort | undefined;
  /** The worktrees to remove, after `acquireRemovableWorktrees` checked them. */
  worktreePaths: OwnerCheckedWorktreePaths;
  /** False makes a worktree with uncommitted changes fail the cleanup. */
  forceWorktreeRemoval?: boolean;
  /**
   * Gets each deleted branch and its tip, so a caller can restore it. With it, Git deletes the tip
   * that it read and keeps the tracking settings of the branch.
   */
  onBranchDeleted?: ((branch: DeletedTaskBranch) => void) | undefined;
  taskStore: TaskBranchDeletePorts["taskStore"];
}) =>
  Effect.gen(function* () {
    if (!terminalService) {
      return yield* Effect.fail(
        new HostDependencyError({
          dependency: "TerminalService",
          operation: worktreeCleanupOperation,
          message: `Terminal service is required for ${worktreeCleanupOperation}.`,
        }),
      );
    }
    const cleanupFiles =
      worktreePaths.length > 0
        ? yield* requireTaskCleanupWorktreeFiles(worktreeFiles, worktreeCleanupOperation)
        : null;

    yield* updateBackgroundOperation((operation) =>
      operation.plan(
        [
          { id: "terminals", label: "Stop task terminals" },
          ...(cleanupFiles ? [{ id: "worktrees", label: "Remove worktrees" }] : []),
          ...(branchNames.length > 0 ? [{ id: "branches", label: "Delete local branches" }] : []),
        ],
        "terminals",
      ),
    );
    yield* runTaskRuntimeCleanup({
      workspaceId,
      progress,
      repoPath,
      taskIds,
      terminalService,
    });

    if (cleanupFiles) {
      yield* backgroundStep(
        { id: "worktrees", label: "Remove worktrees" },
        Effect.gen(function* () {
          for (const worktreePath of worktreePaths) {
            let removedByGit = false;
            const removed = yield* removeTaskWorktree(
              {
                beforeWorktreeRemoval,
                gitPort,
                settingsConfig,
                worktreeFiles: cleanupFiles,
              },
              {
                repoPath,
                worktreePath,
                force: forceWorktreeRemoval,
                managedWorktreeBasePath,
                missingOutsideManagedRootPathPolicy: "skip",
                onGitRemoved: () => {
                  removedByGit = true;
                },
              },
            ).pipe(
              Effect.tapError(() =>
                removedByGit
                  ? addBackgroundStepDetail(
                      "worktrees",
                      `Git removed the worktree at ${worktreePath}. Filesystem cleanup did not finish.`,
                    )
                  : Effect.void,
              ),
            );
            if (!removed) continue;
            progress.removedWorktrees.push(worktreePath);
            yield* updateBackgroundOperation((operation) =>
              operation.addResource("worktrees", {
                kind: "worktree",
                value: worktreePath,
                state: "removed",
              }),
            );
          }
        }),
        () => progress.removedWorktrees.length > 0 && {},
      );
    }

    if (branchNames.length > 0)
      yield* backgroundStep(
        { id: "branches", label: "Delete local branches" },
        Effect.gen(function* () {
          const deleted: string[] = [];
          const deletes = yield* Effect.result(
            Effect.forEach(
              branchNames,
              (branchName, index) =>
                deleteTaskBranchInGit(gitPort, repoPath, branchName, {
                  force: true,
                  keepTip: onBranchDeleted !== undefined,
                }).pipe(
                  // The task worktrees are gone, so a retry cannot find a branch that only the
                  // worktree checkout tied to the task. The error names each branch that stays.
                  Effect.mapError((cause) => {
                    const remaining = branchNames.slice(index).join(" ");
                    return new HostOperationError({
                      operation: "task.cleanup.delete_branch",
                      message: `${errorMessage(cause)} OpenDucktor removed the task worktrees, so a retry may not find the branches ${remaining}. Delete them with git branch -D ${remaining}.`,
                      cause,
                    });
                  }),
                  Effect.andThen((tip) => {
                    if (tip) onBranchDeleted?.(tip);
                    deleted.push(branchName);
                    progress.deletedBranches.push(branchName);
                    return updateBackgroundOperation((operation) =>
                      operation.addResource("branches", {
                        kind: "branch",
                        value: branchName,
                        state: "removed",
                      }),
                    );
                  }),
                ),
              { discard: true },
            ),
          );
          // One write drops the claims of the deleted branches, also after a failed delete.
          if (deleted.length > 0)
            yield* taskStore.releaseTaskBranchClaims({
              workspaceId,
              repoPath,
              branchNames: deleted,
            });
          if (deletes._tag === "Failure") return yield* Effect.fail(deletes.failure);
        }),
      );
  });
