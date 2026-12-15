import type {
  RepoConfig,
  WorkspaceCatalog,
  WorkspaceRemovalPhase,
  WorkspaceRemovalResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { TaskAssetError } from "../../effect/task-asset-error";
import {
  hasNestedNodeErrorCode,
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import type { GitPort, GitPortError } from "../../ports/git-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { SettingsConfigPort, SettingsConfigError } from "../../ports/settings-config-port";
import type {
  TaskStoreError,
  TaskStorePort,
  TaskOwnershipReader,
} from "../../ports/task-repository-ports";
import type { WorktreeFileError } from "../../ports/worktree-file-port";
import type { TaskCleanupPort } from "../../ports/task-cleanup-port";
import type { TaskBranchClaimsPort } from "../../ports/task-branch-claims-port";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import { readSavedRepoConfig, type LocalRepoConfig } from "./shared-repo-settings-reads";
import type { TaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import type {
  WorkspaceActivityBlocker,
  WorkspaceActivityPort,
} from "./workspace-activity-inspector";
import type { WorkspaceAdmissionService } from "./workspace-admission-service";
import type { WorkspaceSettingsError, WorkspaceSettingsService } from "./workspace-settings-model";
import {
  collectWorkspaceTaskWorktreePaths,
  type WorkspaceWorktreeInventoryError,
} from "./workspace-worktree-inventory";

type WorkspaceLifecycleError =
  | GitPortError
  | HostOperationErrorAggregate
  | HostValidationErrorAggregate
  | SettingsConfigError
  | TaskStoreError
  | WorktreeFileError
  | WorkspaceSettingsError
  | WorkspaceWorktreeInventoryError;

export type WorkspaceStoragePort = {
  removeWorkspaceMessageQueues?(workspaceId: string): Effect.Effect<void>;
  removeWorkspaceTaskAssets(workspaceId: string): Effect.Effect<void, TaskAssetError>;
  removeWorkspaceCredentials(repoConfig: LocalRepoConfig): Effect.Effect<void, HostOperationError>;
  /** Closes the browser tabs of the workspace and deletes its browser profile. Idempotent. */
  removeWorkspaceBrowserData(workspaceId: string): Effect.Effect<void, HostOperationError>;
  /** Deletes stored session HTML preview files for the workspace. Idempotent. */
  removeWorkspaceSessionHtmlPreviews(workspaceId: string): Effect.Effect<void, HostOperationError>;
  /** Deletes provider accounts that only the removed workspace used. Logs failures. */
  releaseWorkspaceAccounts(repoConfig: LocalRepoConfig): Effect.Effect<void>;
};

export type WorkspaceLifecycleService = {
  closeWorkspace(input: {
    workspaceId: string;
  }): Effect.Effect<WorkspaceCatalog, WorkspaceLifecycleError>;
  reopenWorkspace(input: {
    workspaceId: string;
  }): Effect.Effect<WorkspaceCatalog, WorkspaceLifecycleError>;
  removeWorkspace(input: {
    workspaceId: string;
    removeTaskWorktrees: boolean;
  }): Effect.Effect<
    { catalog: WorkspaceCatalog; result: WorkspaceRemovalResult },
    WorkspaceLifecycleError
  >;
};

type CreateWorkspaceLifecycleServiceInput = {
  activity: WorkspaceActivityPort;
  hasUnresolvedHandoff: (workspaceId: string) => boolean;
  admission: Pick<
    WorkspaceAdmissionService,
    | "blockWorkspace"
    | "forgetWorkspace"
    | "releaseReservation"
    | "reserveWorkspace"
    | "unblockWorkspace"
    | "withAdministrativeAccess"
  >;
  gitPort: Pick<GitPort, "canonicalizePath" | "listWorktrees">;
  /** The path checks of the server: they read the disk of the runner. */
  filesystem: Pick<FilesystemPort, "canonicalize" | "exists">;
  settingsConfig: SettingsConfigPort;
  storage: WorkspaceStoragePort;
  taskSessionLifecycleCoordinator: Pick<TaskSessionLifecycleCoordinator, "runWorkspaceLifecycle">;
  taskStore: Pick<TaskStorePort, "listTaskIds" | "listAgentSessionsForTasks">;
  branchClaims: Pick<TaskBranchClaimsPort, "list">;
  runnerId: string;
  /** The checkouts of the runner. Removal forgets the checkout before the registration goes. */
  checkouts: Pick<WorkspaceCheckoutsPort, "read" | "forget">;
  taskOwnership: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
  workspaceSettingsService: WorkspaceSettingsService;
  onWorkspaceReopened: (workspaceId: string) => void;
  /** Removes each task worktree on the runner of the checkout, in one operation. */
  /** Resolves the task worktrees and removes them on the runner of the checkout. */
  worktreeRemoval: Pick<TaskCleanupPort, "removeWorktrees" | "readTaskWorktrees">;
};

const blockingActivityMessage = (blockers: WorkspaceActivityBlocker[]): string =>
  `Stop the running work before closing or removing this workspace: ${blockers.map(({ label }) => label).join("; ")}.`;

export const createWorkspaceLifecycleService = ({
  activity,
  hasUnresolvedHandoff,
  admission,
  gitPort,
  filesystem,
  settingsConfig,
  storage,
  taskSessionLifecycleCoordinator,
  taskStore,
  branchClaims,
  runnerId,
  checkouts,
  taskOwnership,
  workspaceSettingsService,
  onWorkspaceReopened,
  worktreeRemoval,
}: CreateWorkspaceLifecycleServiceInput): WorkspaceLifecycleService => {
  // Close, reopen, and removal read no shared file, so a missing checkout or a broken file
  // cannot keep a workspace. Task branches stay owned through their claims and the saved prefix.
  const requireTarget = (workspaceId: string) =>
    readSavedRepoConfig({ settingsConfig, runnerId, checkouts }, workspaceId);

  const assertNoBlockingActivity = (workspaceId: string) =>
    Effect.gen(function* () {
      const blockers = yield* activity.inspect(workspaceId);
      if (blockers.length > 0) {
        return yield* Effect.fail(
          new HostValidationError({
            message: blockingActivityMessage(blockers),
            field: "workspaceId",
            details: { blockers, workspaceId },
          }),
        );
      }
    });

  const assertWorkspacePathUnchanged = (repoPath: string) =>
    Effect.gen(function* () {
      const canonicalRepoPath = yield* filesystem.canonicalize(repoPath).pipe(
        Effect.catchTag("HostOperationError", (error) =>
          // Workspace setup stores the canonical path. Keep it if the directory is missing.
          hasNestedNodeErrorCode(error, "ENOENT") ? Effect.succeed(repoPath) : Effect.fail(error),
        ),
      );
      if (canonicalRepoPath !== repoPath) {
        return yield* Effect.fail(
          new HostValidationError({
            message: `Workspace repository path resolved to a different location: ${canonicalRepoPath}. Restore the original repository path and retry.`,
            field: "repoPath",
            details: { expectedRepoPath: repoPath, canonicalRepoPath },
          }),
        );
      }
    });

  const persistProgress = (
    workspaceId: string,
    phase: WorkspaceRemovalPhase,
    pendingWorktreePath: string | null,
  ) =>
    workspaceSettingsService.recordWorkspaceRemovalProgress({
      workspaceId,
      phase,
      pendingWorktreePath,
    });

  const failRemovalPhase = (
    workspaceId: string,
    phase: WorkspaceRemovalPhase,
    removedWorktrees: string[],
    failedPath: string | undefined,
    message: string,
    cause: unknown,
  ) =>
    Effect.fail(
      new HostOperationError({
        operation: `workspace.removeWorkspace.${phase}`,
        message,
        cause: cause instanceof Error ? cause : new Error(String(cause)),
        details: { failedPath, phase, removedWorktrees, workspaceId },
      }),
    );

  const executeRemoval = (
    input: {
      workspaceId: string;
      removeTaskWorktrees: boolean;
    },
    repoConfig: RepoConfig,
  ) =>
    Effect.gen(function* () {
      // A retry after the runner forgot the checkout only deletes the registration.
      if (!repoConfig.checkout) {
        const catalog = yield* workspaceSettingsService.removeWorkspaceRegistration(
          input.workspaceId,
        );
        admission.forgetWorkspace(input.workspaceId);
        return { catalog, result: { removedWorktrees: [] } };
      }
      const { repoPath } = repoConfig.checkout;
      if (hasUnresolvedHandoff(input.workspaceId)) {
        return yield* new HostValidationError({
          field: "workspaceId",
          message: "Use Check delivery in the affected chat before removing this workspace.",
        });
      }
      yield* assertNoBlockingActivity(input.workspaceId);
      const startedRecord = yield* workspaceSettingsService.beginWorkspaceRemoval({
        workspaceId: input.workspaceId,
        removeTaskWorktrees: input.removeTaskWorktrees,
      });
      const pendingWorktreePath = yield* workspaceSettingsService.readPendingRemovalWorktree(
        input.workspaceId,
      );
      const removeTaskWorktrees = startedRecord.removeTaskWorktrees;
      admission.blockWorkspace({
        reason: "removal",
        workspaceId: input.workspaceId,
      });
      // The removal reservation blocks ordinary session reads. Cleanup still has
      // to resolve saved descendants before releasing the workspace.
      yield* admission.withAdministrativeAccess(
        input.workspaceId,
        activity.releaseSessions(input.workspaceId),
      );

      const removedWorktrees: string[] = [];
      let phase = startedRecord.phase;

      if (phase === "worktrees" && removeTaskWorktrees) {
        if (pendingWorktreePath !== null && !(yield* filesystem.exists(pendingWorktreePath))) {
          yield* persistProgress(input.workspaceId, "worktrees", null);
        }
        const worktreePaths = yield* admission.withAdministrativeAccess(
          input.workspaceId,
          collectWorkspaceTaskWorktreePaths(
            {
              gitPort,
              filesystem,
              taskWorktrees: worktreeRemoval,
              taskStore,
              branchClaims,
              taskOwnership,
              workspaceSettingsService,
            },
            repoConfig,
            pendingWorktreePath,
          ),
        );
        for (const worktreePath of worktreePaths) {
          yield* persistProgress(input.workspaceId, "worktrees", worktreePath);
          const result = yield* Effect.result(
            worktreeRemoval.removeWorktrees(
              {
                workspaceId: input.workspaceId,
                repoPath,
                worktreePaths: [worktreePath],
                force: true,
                // Workspace removal runs no before worktree removal commands.
                beforeWorktreeRemoval: [],
                operation: "workspace_remove",
              },
              { onGitRemoved: () => {}, onFinished: () => {} },
            ),
          );
          if (result._tag === "Failure") {
            return yield* failRemovalPhase(
              input.workspaceId,
              "worktrees",
              removedWorktrees,
              worktreePath,
              `Removed ${removedWorktrees.length} task worktree(s). Failed to remove ${worktreePath}: ${result.failure.message}. Retry removal to continue. Local branches and committed history stay.`,
              result.failure,
            );
          }
          removedWorktrees.push(worktreePath);
          yield* persistProgress(input.workspaceId, "worktrees", null);
        }
        phase = "attachments";
        yield* persistProgress(input.workspaceId, phase, null);
      }

      if (phase === "attachments") {
        const assetsResult = yield* Effect.result(
          storage.removeWorkspaceTaskAssets(input.workspaceId),
        );
        if (assetsResult._tag === "Failure") {
          return yield* failRemovalPhase(
            input.workspaceId,
            "attachments",
            removedWorktrees,
            undefined,
            `Failed to remove workspace task attachments: ${assetsResult.failure.message}. Retry removal to continue.`,
            assetsResult.failure,
          );
        }
        phase = "task_store";
        yield* persistProgress(input.workspaceId, phase, null);
      }

      yield* storage.removeWorkspaceCredentials(repoConfig);
      yield* storage.removeWorkspaceBrowserData(input.workspaceId);
      yield* storage.removeWorkspaceSessionHtmlPreviews(input.workspaceId);
      // The runner forgets the checkout and its branch claims, then the server deletes the
      // registration. A retry after a failure here runs each step again.
      yield* checkouts.forget(input.workspaceId);
      const catalog = yield* workspaceSettingsService.removeWorkspaceRegistration(
        input.workspaceId,
      );
      yield* storage.removeWorkspaceMessageQueues?.(input.workspaceId) ?? Effect.void;
      yield* storage.releaseWorkspaceAccounts(repoConfig);
      admission.forgetWorkspace(input.workspaceId);
      return { catalog, result: { removedWorktrees } };
    });

  const runUnderReservation = <A, E, R>(
    input: {
      operation: "close" | "reopen" | "remove";
      workspaceId: string;
    },
    use: () => Effect.Effect<A, E, R>,
  ) =>
    Effect.acquireUseRelease(admission.reserveWorkspace(input), use, () =>
      Effect.sync(() => admission.releaseReservation(input.workspaceId)),
    );

  return {
    closeWorkspace(input) {
      return Effect.gen(function* () {
        const repoConfig = yield* requireTarget(input.workspaceId);
        if (repoConfig.closed) {
          return yield* workspaceSettingsService.getWorkspaceCatalog();
        }
        const { repoPath } = yield* requireCheckout(repoConfig);
        yield* assertWorkspacePathUnchanged(repoPath);
        return yield* taskSessionLifecycleCoordinator.runWorkspaceLifecycle(
          input.workspaceId,
          "close",
          runUnderReservation(
            {
              operation: "close",
              workspaceId: input.workspaceId,
            },
            () =>
              Effect.gen(function* () {
                yield* assertNoBlockingActivity(input.workspaceId);
                const catalog = yield* workspaceSettingsService.closeWorkspace(input.workspaceId);
                admission.blockWorkspace({
                  reason: "closed",
                  workspaceId: input.workspaceId,
                });
                return catalog;
              }),
          ),
        );
      });
    },
    reopenWorkspace(input) {
      return Effect.gen(function* () {
        const repoConfig = yield* requireTarget(input.workspaceId);
        if (!repoConfig.closed) {
          return yield* workspaceSettingsService.getWorkspaceCatalog();
        }
        yield* requireCheckout(repoConfig);
        const catalog = yield* runUnderReservation(
          {
            operation: "reopen",
            workspaceId: input.workspaceId,
          },
          () =>
            Effect.gen(function* () {
              const catalog = yield* workspaceSettingsService.reopenWorkspace(input.workspaceId);
              admission.unblockWorkspace(input.workspaceId);
              return catalog;
            }),
        );
        onWorkspaceReopened(input.workspaceId);
        return catalog;
      });
    },
    removeWorkspace(input) {
      return Effect.gen(function* () {
        const repoConfig = yield* requireTarget(input.workspaceId);
        const repoPath = repoConfig.checkout?.repoPath ?? null;
        if (repoPath === null) return yield* executeRemoval(input, repoConfig);
        yield* assertWorkspacePathUnchanged(repoPath);
        return yield* taskSessionLifecycleCoordinator.runWorkspaceLifecycle(
          input.workspaceId,
          "remove",
          runUnderReservation(
            {
              operation: "remove",
              workspaceId: input.workspaceId,
            },
            () => executeRemoval(input, repoConfig),
          ),
        );
      });
    },
  };
};
