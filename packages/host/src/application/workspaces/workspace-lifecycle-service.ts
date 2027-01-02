import { checkoutConfigOf, joinRepoConfig } from "../../config/server-settings";
import {
  checkoutForRunner,
  isNoProjectWorkspace,
  type RepoConfig,
  type WorkspaceCatalog,
  type WorkspaceRemovalPhase,
  type WorkspaceRemovalResult,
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
import type {
  ServerRepoConfig,
  SettingsConfigPort,
  SettingsConfigError,
} from "../../ports/settings-config-port";
import type {
  TaskStoreError,
  TaskStorePort,
  TaskOwnershipReader,
} from "../../ports/task-repository-ports";
import type { WorktreeFileError } from "../../ports/worktree-file-port";
import type { TaskCleanupPort } from "../../ports/task-cleanup-port";
import type { TaskBranchClaimsPort } from "../../ports/task-branch-claims-port";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import { workspaceNotConfigured } from "./shared-repo-settings-reads";
import type { TaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import type {
  WorkspaceActivityBlocker,
  WorkspaceActivityPort,
} from "./workspace-activity-inspector";
import type { WorkspaceAdmissionService } from "./workspace-admission-service";
import {
  validateGitRepoPath,
  type WorkspaceSettingsError,
  type WorkspaceSettingsService,
} from "./workspace-settings-model";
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
  removeWorkspaceQueueAttachments(
    workspaceId: string,
  ): Effect.Effect<void, HostOperationErrorAggregate>;
  removeWorkspaceTaskAssets(workspaceId: string): Effect.Effect<void, TaskAssetError>;
  removeWorkspaceCredentials(
    repoConfig: ServerRepoConfig,
    repoPaths: readonly string[],
  ): Effect.Effect<void, HostOperationError>;
  /** Closes the browser tabs of the workspace and deletes its browser profile. Idempotent. */
  removeWorkspaceBrowserData(workspaceId: string): Effect.Effect<void, HostOperationError>;
  /** Deletes stored session HTML preview files for the workspace. Idempotent. */
  removeWorkspaceSessionHtmlPreviews(workspaceId: string): Effect.Effect<void, HostOperationError>;
  /** Deletes provider accounts that only the removed workspace used. Logs failures. */
  releaseWorkspaceAccounts(repoConfig: ServerRepoConfig): Effect.Effect<void>;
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

type CheckoutOwner = {
  runnerId: string;
  run<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>;
};
type RemovalTarget = CheckoutOwner & {
  config: RepoConfig;
  repoPath: string;
  pending: string | null;
};
type CreateWorkspaceLifecycleServiceInput = {
  owners(
    workspaceId: string,
    scope: "all" | "online",
  ): Effect.Effect<CheckoutOwner[], WorkspaceLifecycleError>;
  onRemoved(workspaceId: string): Effect.Effect<void>;
  activity: WorkspaceActivityPort;
  hasUnresolvedHandoff: (workspaceId: string) => boolean;
  admission: Pick<
    WorkspaceAdmissionService,
    | "blockWorkspace"
    | "releaseReservation"
    | "reserveWorkspace"
    | "unblockWorkspace"
    | "withAdministrativeAccess"
  >;
  gitPort: Pick<GitPort, "canonicalizePath" | "listWorktrees">;
  /** The path checks of the server: they read the disk of the runner. */
  filesystem: Pick<FilesystemPort, "canonicalize" | "exists" | "join">;
  settingsConfig: SettingsConfigPort;
  storage: WorkspaceStoragePort;
  taskSessionLifecycleCoordinator: Pick<TaskSessionLifecycleCoordinator, "runWorkspaceLifecycle">;
  taskStore: Pick<TaskStorePort, "listTaskIds" | "listAgentSessionsForTasks">;
  branchClaims: Pick<TaskBranchClaimsPort, "list">;
  /** The checkouts of the runner. Removal forgets the checkout before the registration goes. */
  checkouts: Pick<WorkspaceCheckoutsPort, "read" | "forget">;
  taskOwnership: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
  workspaceSettingsService: WorkspaceSettingsService;
  onWorkspaceReopened: (workspaceId: string) => void;
  /** Resolves the task worktrees and removes them on the runner of the checkout. */
  worktreeRemoval: Pick<TaskCleanupPort, "removeWorktrees" | "readTaskWorktrees">;
};

const blockingActivityMessage = (blockers: WorkspaceActivityBlocker[]): string =>
  `Stop the running work before closing or removing this workspace: ${blockers.map(({ label }) => label).join("; ")}.`;

const requireRepositoryWorkspace = (workspaceId: string, operation: "close" | "remove") =>
  isNoProjectWorkspace(workspaceId)
    ? Effect.fail(
        new HostValidationError({
          field: "workspaceId",
          message: `OpenDucktor cannot ${operation} No project, because it is a system workspace. Archive its sessions instead.`,
        }),
      )
    : Effect.void;

export const createWorkspaceLifecycleService = ({
  activity,
  owners,
  onRemoved,
  hasUnresolvedHandoff,
  admission,
  gitPort,
  filesystem,
  settingsConfig,
  storage,
  taskSessionLifecycleCoordinator,
  taskStore,
  branchClaims,
  checkouts,
  taskOwnership,
  workspaceSettingsService,
  onWorkspaceReopened,
  worktreeRemoval,
}: CreateWorkspaceLifecycleServiceInput): WorkspaceLifecycleService => {
  const requireSaved = (workspaceId: string) =>
    settingsConfig
      .readRepoConfig(workspaceId)
      .pipe(
        Effect.flatMap((saved) =>
          saved ? Effect.succeed(saved) : Effect.fail(workspaceNotConfigured(workspaceId)),
        ),
      );
  // A lifecycle action reads the saved paths even when a shared file is broken.
  const readTarget = (saved: ServerRepoConfig, owner: CheckoutOwner) =>
    owner
      .run(checkouts.read(saved.workspaceId))
      .pipe(
        Effect.map((checkout) => joinRepoConfig(saved, checkoutConfigOf(owner.runnerId, checkout))),
      );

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

  const assertWorkspacePathUnchanged = (
    repoPath: string,
    operation: "reopen" | "close" | "remove",
  ) =>
    Effect.gen(function* () {
      const canonicalRepoPath =
        operation === "reopen"
          ? yield* validateGitRepoPath(filesystem, repoPath)
          : yield* filesystem.canonicalize(repoPath).pipe(
              Effect.catchTag("HostOperationError", (error) =>
                // Workspace setup stores the canonical path. Keep it if the directory is missing.
                hasNestedNodeErrorCode(error, "ENOENT")
                  ? Effect.succeed(repoPath)
                  : Effect.fail(error),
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
        cause,
        details: { failedPath, phase, removedWorktrees, workspaceId },
      }),
    );

  const removeWorktrees = (target: RemovalTarget, removedWorktrees: string[]) =>
    target.run(
      Effect.gen(function* () {
        const { config, repoPath, pending: pendingWorktreePath } = target;
        const { workspaceId } = config;
        if (pendingWorktreePath !== null && !(yield* filesystem.exists(pendingWorktreePath))) {
          yield* persistProgress(workspaceId, "worktrees", null);
        }
        const worktreePaths = yield* admission.withAdministrativeAccess(
          workspaceId,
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
            config,
            pendingWorktreePath,
          ),
        );
        for (const worktreePath of worktreePaths) {
          yield* persistProgress(workspaceId, "worktrees", worktreePath);
          const result = yield* Effect.result(
            worktreeRemoval.removeWorktrees(
              {
                workspaceId,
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
              workspaceId,
              "worktrees",
              removedWorktrees,
              worktreePath,
              `Removed ${removedWorktrees.length} task worktree(s). Failed to remove ${worktreePath}: ${result.failure.message}. Retry removal to continue. Local branches and committed history stay.`,
              result.failure,
            );
          }
          removedWorktrees.push(worktreePath);
          yield* persistProgress(workspaceId, "worktrees", null);
        }
      }),
    );

  const executeRemoval = (input: { workspaceId: string; removeTaskWorktrees: boolean }) =>
    Effect.gen(function* () {
      const { workspaceId } = input;
      if (hasUnresolvedHandoff(workspaceId))
        return yield* new HostValidationError({
          field: "workspaceId",
          message: "Use Check delivery in the affected chat before removing this workspace.",
        });
      const targets: RemovalTarget[] = [];
      const saved = yield* requireSaved(workspaceId);
      for (const owner of yield* owners(workspaceId, "all")) {
        const config = yield* readTarget(saved, owner);
        const checkout = checkoutForRunner(config, owner.runnerId);
        // The final phase can resume after this runner already forgot the checkout.
        if (!checkout && config.removal?.phase === "task_store") continue;
        if (!checkout)
          return yield* new HostValidationError({
            field: "runnerId",
            message: `Runner ${owner.runnerId} did not confirm the checkout. Restore its runner store before removing the workspace.`,
          });
        yield* owner.run(assertWorkspacePathUnchanged(checkout.repoPath, "remove"));
        yield* owner.run(assertNoBlockingActivity(workspaceId));
        const pending = yield* owner.run(
          workspaceSettingsService.readPendingRemovalWorktree(workspaceId),
        );
        targets.push({ ...owner, config, repoPath: checkout.repoPath, pending });
      }
      const removedWorktrees: string[] = [];
      const started = yield* workspaceSettingsService.beginWorkspaceRemoval({
        workspaceId,
        removeTaskWorktrees:
          input.removeTaskWorktrees || targets.some((target) => target.pending !== null),
      });
      admission.blockWorkspace({ reason: "removal", workspaceId });
      // The removal reservation blocks ordinary session reads. Cleanup must still resolve descendants.
      yield* admission.withAdministrativeAccess(
        workspaceId,
        Effect.forEach(targets, (target) => target.run(activity.releaseSessions(workspaceId)), {
          discard: true,
        }),
      );
      let phase = started.phase;
      if (phase === "worktrees" && started.removeTaskWorktrees) {
        for (const target of targets) yield* removeWorktrees(target, removedWorktrees);
        phase = "attachments";
        yield* persistProgress(workspaceId, phase, null);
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
        yield* persistProgress(workspaceId, phase, null);
      }

      yield* storage.removeWorkspaceCredentials(
        saved,
        targets.map(({ repoPath }) => repoPath),
      );
      for (const target of targets) {
        yield* target.run(storage.removeWorkspaceBrowserData(workspaceId));
        yield* target.run(storage.removeWorkspaceSessionHtmlPreviews(workspaceId));
        yield* target.run(storage.removeWorkspaceQueueAttachments(workspaceId));
        yield* target.run(checkouts.forget(workspaceId));
      }
      const catalog = yield* workspaceSettingsService.removeWorkspaceRegistration(workspaceId);
      yield* onRemoved(workspaceId);
      yield* storage.releaseWorkspaceAccounts(saved);
      admission.unblockWorkspace(workspaceId);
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
        yield* requireRepositoryWorkspace(input.workspaceId, "close");
        const saved = yield* requireSaved(input.workspaceId);
        if (saved.closed) {
          return yield* workspaceSettingsService.getWorkspaceCatalog();
        }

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
                for (const owner of yield* owners(input.workspaceId, "all")) {
                  const config = yield* readTarget(saved, owner);
                  const { repoPath } = yield* requireCheckout(config, owner.runnerId);
                  yield* owner.run(assertWorkspacePathUnchanged(repoPath, "close"));
                  yield* owner.run(assertNoBlockingActivity(input.workspaceId));
                }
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
        const saved = yield* requireSaved(input.workspaceId);
        if (!saved.closed) {
          return yield* workspaceSettingsService.getWorkspaceCatalog();
        }
        const catalog = yield* runUnderReservation(
          {
            operation: "reopen",
            workspaceId: input.workspaceId,
          },
          () =>
            Effect.gen(function* () {
              for (const owner of yield* owners(input.workspaceId, "online")) {
                const config = yield* readTarget(saved, owner);
                const { repoPath } = yield* requireCheckout(config, owner.runnerId);
                yield* owner.run(assertWorkspacePathUnchanged(repoPath, "reopen"));
              }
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
        yield* requireRepositoryWorkspace(input.workspaceId, "remove");
        return yield* taskSessionLifecycleCoordinator.runWorkspaceLifecycle(
          input.workspaceId,
          "remove",
          runUnderReservation(
            {
              operation: "remove",
              workspaceId: input.workspaceId,
            },
            () => executeRemoval(input),
          ),
        );
      });
    },
  };
};
