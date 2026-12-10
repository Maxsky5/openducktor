import type {
  RepoConfig,
  WorkspaceCatalog,
  WorkspaceRemovalPhase,
  WorkspaceRemovalResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { workspaceLifecyclePathChange } from "../../domain/workspace-scope";
import type { TaskAssetError } from "../../effect/task-asset-error";
import {
  hasNestedNodeErrorCode,
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import type { GitPort, GitPortError } from "../../ports/git-port";
import type { SettingsConfigPort, SettingsConfigError } from "../../ports/settings-config-port";
import type {
  TaskStoreError,
  TaskStorePort,
  TaskOwnershipReader,
} from "../../ports/task-repository-ports";
import type { WorktreeFileError, WorktreeFilePort } from "../../ports/worktree-file-port";
import { readSavedRepoConfig, type LocalRepoConfig } from "./shared-repo-settings-reads";
import { managedWorktreeBaseForRepoConfig } from "../git/managed-worktree-roots";
import { removeWorktreeAndFilesystemPath } from "../git/worktree-removal";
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
    expectedRepoPath: string;
  }): Effect.Effect<WorkspaceCatalog, WorkspaceLifecycleError>;
  reopenWorkspace(input: {
    workspaceId: string;
    expectedRepoPath: string;
  }): Effect.Effect<WorkspaceCatalog, WorkspaceLifecycleError>;
  removeWorkspace(input: {
    workspaceId: string;
    expectedRepoPath: string;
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
  gitPort: Pick<
    GitPort,
    "canonicalizePath" | "isRegisteredWorktree" | "listWorktrees" | "removeWorktree"
  >;
  settingsConfig: SettingsConfigPort;
  storage: WorkspaceStoragePort;
  taskSessionLifecycleCoordinator: Pick<TaskSessionLifecycleCoordinator, "runWorkspaceLifecycle">;
  taskStore: Pick<TaskStorePort, "listTaskBranchClaims" | "listAgentSessionsForTasks">;
  taskOwnership: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
  workspaceSettingsService: WorkspaceSettingsService;
  onWorkspaceReopened: (repoPath: string) => void;
  worktreeFiles: Pick<
    WorktreeFilePort,
    "pathIsWithinRoot" | "removePathIfPresent" | "resolvePathWithinRoot" | "resolveWorktreePath"
  >;
};

const blockingActivityMessage = (blockers: WorkspaceActivityBlocker[]): string =>
  `Stop the running work before closing or removing this workspace: ${blockers.map(({ label }) => label).join("; ")}.`;

export const createWorkspaceLifecycleService = ({
  activity,
  hasUnresolvedHandoff,
  admission,
  gitPort,
  settingsConfig,
  storage,
  taskSessionLifecycleCoordinator,
  taskStore,
  taskOwnership,
  workspaceSettingsService,
  onWorkspaceReopened,
  worktreeFiles,
}: CreateWorkspaceLifecycleServiceInput): WorkspaceLifecycleService => {
  const requireTarget = (workspaceId: string, expectedRepoPath: string) =>
    Effect.gen(function* () {
      // Close, reopen, and removal read no shared file, so a missing checkout or a broken file
      // cannot keep a workspace. Task branches stay owned through their claims and the saved prefix.
      const repoConfig = yield* readSavedRepoConfig(settingsConfig, workspaceId);
      const change = workspaceLifecyclePathChange(repoConfig, expectedRepoPath);
      if (change) return yield* change;
      return repoConfig;
    });

  const assertNoBlockingActivity = (repoPath: string) =>
    Effect.gen(function* () {
      const blockers = yield* activity.inspect(repoPath);
      if (blockers.length > 0) {
        return yield* Effect.fail(
          new HostValidationError({
            message: blockingActivityMessage(blockers),
            field: "workspaceId",
            details: { blockers, repoPath },
          }),
        );
      }
    });

  const assertWorkspacePathUnchanged = (repoPath: string) =>
    Effect.gen(function* () {
      const canonicalRepoPath = yield* settingsConfig.canonicalizePath(repoPath).pipe(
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
      expectedRepoPath: string;
      removeTaskWorktrees: boolean;
    },
    repoConfig: RepoConfig,
  ) =>
    Effect.gen(function* () {
      if (hasUnresolvedHandoff(input.workspaceId)) {
        return yield* new HostValidationError({
          field: "workspaceId",
          message: "Use Check delivery in the affected chat before removing this workspace.",
        });
      }
      yield* assertNoBlockingActivity(repoConfig.repoPath);
      const startedRecord = yield* workspaceSettingsService.beginWorkspaceRemoval({
        workspaceId: input.workspaceId,
        expectedRepoPath: input.expectedRepoPath,
        removeTaskWorktrees: input.removeTaskWorktrees,
      });
      const removeTaskWorktrees = startedRecord.removeTaskWorktrees;
      admission.blockWorkspace({
        reason: "removal",
        repoPath: repoConfig.repoPath,
        workspaceId: input.workspaceId,
      });
      yield* activity.releaseSessions(repoConfig.repoPath);

      const removedWorktrees: string[] = [];
      let phase = startedRecord.phase;

      if (phase === "worktrees" && removeTaskWorktrees) {
        if (
          startedRecord.pendingWorktreePath !== null &&
          !(yield* settingsConfig.pathExists(startedRecord.pendingWorktreePath))
        ) {
          yield* persistProgress(input.workspaceId, "worktrees", null);
        }
        const worktreePaths = yield* admission.withAdministrativeAccess(
          input.workspaceId,
          collectWorkspaceTaskWorktreePaths(
            { gitPort, settingsConfig, taskStore, taskOwnership, workspaceSettingsService },
            repoConfig,
            startedRecord.pendingWorktreePath,
          ),
        );
        const managedWorktreeBasePath = managedWorktreeBaseForRepoConfig(
          settingsConfig,
          repoConfig,
        );
        for (const worktreePath of worktreePaths) {
          yield* persistProgress(input.workspaceId, "worktrees", worktreePath);
          const result = yield* Effect.result(
            removeWorktreeAndFilesystemPath(
              { gitPort, settingsConfig, worktreeFiles },
              {
                force: true,
                managedWorktreeBasePath,
                missingOutsideManagedRootPathPolicy: "skip",
                repoPath: repoConfig.repoPath,
                worktreePath,
              },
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
      const catalog = yield* workspaceSettingsService.removeWorkspaceRegistration(
        input.workspaceId,
        input.expectedRepoPath,
      );
      yield* storage.removeWorkspaceMessageQueues?.(input.workspaceId) ?? Effect.void;
      yield* storage.releaseWorkspaceAccounts(repoConfig);
      admission.forgetWorkspace(input.workspaceId);
      return { catalog, result: { removedWorktrees } };
    });

  const runUnderReservation = <A, E, R>(
    input: {
      operation: "close" | "reopen" | "remove";
      repoPath: string;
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
        const repoConfig = yield* requireTarget(input.workspaceId, input.expectedRepoPath);
        if (repoConfig.closed) {
          return yield* workspaceSettingsService.getWorkspaceCatalog();
        }
        yield* assertWorkspacePathUnchanged(repoConfig.repoPath);
        return yield* taskSessionLifecycleCoordinator.runWorkspaceLifecycle(
          repoConfig.repoPath,
          "close",
          runUnderReservation(
            {
              operation: "close",
              repoPath: repoConfig.repoPath,
              workspaceId: input.workspaceId,
            },
            () =>
              Effect.gen(function* () {
                yield* assertNoBlockingActivity(repoConfig.repoPath);
                const catalog = yield* workspaceSettingsService.closeWorkspace(
                  input.workspaceId,
                  input.expectedRepoPath,
                );
                admission.blockWorkspace({
                  reason: "closed",
                  repoPath: repoConfig.repoPath,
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
        const repoConfig = yield* requireTarget(input.workspaceId, input.expectedRepoPath);
        if (!repoConfig.closed) {
          return yield* workspaceSettingsService.getWorkspaceCatalog();
        }
        const catalog = yield* runUnderReservation(
          {
            operation: "reopen",
            repoPath: repoConfig.repoPath,
            workspaceId: input.workspaceId,
          },
          () =>
            Effect.gen(function* () {
              const catalog = yield* workspaceSettingsService.reopenWorkspace(
                input.workspaceId,
                input.expectedRepoPath,
              );
              admission.unblockWorkspace(input.workspaceId);
              return catalog;
            }),
        );
        onWorkspaceReopened(repoConfig.repoPath);
        return catalog;
      });
    },
    removeWorkspace(input) {
      return Effect.gen(function* () {
        const repoConfig = yield* requireTarget(input.workspaceId, input.expectedRepoPath);
        yield* assertWorkspacePathUnchanged(repoConfig.repoPath);
        return yield* taskSessionLifecycleCoordinator.runWorkspaceLifecycle(
          repoConfig.repoPath,
          "remove",
          runUnderReservation(
            {
              operation: "remove",
              repoPath: repoConfig.repoPath,
              workspaceId: input.workspaceId,
            },
            () => executeRemoval(input, repoConfig),
          ),
        );
      });
    },
  };
};
