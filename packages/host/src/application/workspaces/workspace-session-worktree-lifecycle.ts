import type {
  GitTargetBranch,
  RepoConfig,
  WorkspaceSessionArchivePreview,
  WorkspaceSessionExecutionTarget,
  WorkspaceSessionRefInput,
} from "@openducktor/contracts";
import { Cause, Effect, Exit } from "effect";
import {
  canonicalTargetBranch,
  checkoutBranch,
  targetBranchRef,
} from "../../domain/task/task-branch-policy";
import { type HostError, HostOperationError, HostValidationError } from "../../effect/host-errors";
import { WORKTREE_TARGET_FETCH_OPERATION } from "../../ports/worktree-start-port";
import {
  formatRepositoryLabel,
  resolveRunnerLabel,
  worktreeTargetFetchFailure,
  worktreeTargetMissingError,
} from "../git/worktree-target-errors";
import { type WorkspaceSessionTargetDependencies } from "./workspace-session-target";
import { validateRemovableBranch } from "./workspace-session-branch-protection";

type WorktreeTarget = Extract<WorkspaceSessionExecutionTarget, { kind: "local_worktree" }>;

/**
 * The settings of an archive that removes a worktree: the default target is protected.
 * `repoPath` is the canonical checkout folder of the workspace.
 */
type ArchiveConfig = Pick<RepoConfig, "workspaceId" | "defaultTargetBranch"> & {
  repoPath: string;
  workspaceName?: string | undefined;
};
/** The settings of a worktree that a restore creates again. A failed restore removes it again. */
type RestoreConfig = ArchiveConfig &
  Pick<RepoConfig, "worktreeCopyPaths" | "actions" | "environment">;

/** The archive preview of the worktree itself. The caller adds the owners. */
type WorktreeArchivePreview = Omit<WorkspaceSessionArchivePreview, "sharedWith" | "taskOwners">;

/** The branch that an archive or a failed restore must not delete. */
const protectedBranchOf = (config: ArchiveConfig) => ({
  repoPath: config.repoPath,
  protectedBranch: checkoutBranch(config.defaultTargetBranch),
});

export const readWorkspaceSessionArchivePreview = (
  dependencies: WorkspaceSessionTargetDependencies,
  config: ArchiveConfig,
  target: WorktreeTarget,
): Effect.Effect<WorktreeArchivePreview, HostError> =>
  Effect.gen(function* () {
    const { git, filesystem } = dependencies;
    if (target.workingDirectory === config.repoPath) {
      return yield* new HostValidationError({
        field: "workingDirectory",
        message: "Cannot remove the repository checkout as a session worktree.",
      });
    }
    const [worktreeExists, leftover] = yield* Effect.all(
      [
        filesystem.exists(target.workingDirectory),
        dependencies.sessionWorktrees.readLeftover({
          workspaceId: config.workspaceId,
          repoPath: config.repoPath,
          workingDirectory: target.workingDirectory,
        }),
      ],
      { concurrency: 2 },
    );
    if (!worktreeExists) {
      yield* validateRemovableBranch(git, protectedBranchOf(config), target.branchName);
      return {
        branchName: target.branchName,
        worktreeExists: false,
        hasUncommittedChanges: false,
      };
    }
    if (leftover !== null) {
      if (!leftover.isManaged) {
        return yield* new HostValidationError({
          field: "removeWorktree",
          message: `Git no longer tracks ${target.workingDirectory}, and the folder is outside the worktree folder of this workspace. Turn off worktree removal to archive this session.`,
        });
      }
      yield* validateRemovableBranch(git, protectedBranchOf(config), target.branchName);
      return {
        branchName: target.branchName,
        worktreeExists: true,
        hasUncommittedChanges: leftover.fileCount > 0,
        leftoverFileCount: leftover.fileCount,
      };
    }
    yield* dependencies.checkoutReads.validateSessionTarget(config.repoPath, target);
    const current = yield* git.getCurrentBranch(target.workingDirectory);
    if (current.detached || !current.name) {
      return yield* new HostValidationError({
        field: "removeWorktree",
        message:
          "This worktree has detached HEAD. Turn off worktree removal to archive this session.",
      });
    }
    yield* validateRemovableBranch(git, protectedBranchOf(config), current.name);
    const changes = yield* git.getStatus(target.workingDirectory);
    return {
      branchName: current.name,
      worktreeExists: true,
      hasUncommittedChanges: changes.length > 0,
    };
  });

/**
 * Removes the worktree of a session and its branch. The runner of the checkout runs the removal in
 * one operation.
 */
export const removeWorkspaceSessionWorktree = (
  dependencies: WorkspaceSessionTargetDependencies,
  config: ArchiveConfig,
  target: WorktreeTarget,
  worktreePath: string,
) =>
  Effect.gen(function* () {
    if (target.branchName === null)
      return yield* new HostValidationError({
        field: "branchName",
        message: "Cannot remove a detached worktree. Turn off worktree removal.",
      });
    yield* dependencies.sessionWorktrees.removeSessionWorktree({
      workspaceId: config.workspaceId,
      ...protectedBranchOf(config),
      workingDirectory: target.workingDirectory,
      worktreePath,
      branchName: target.branchName,
    });
    return { ...target, worktreeState: "removed" as const };
  });

/**
 * Restores the removed worktree of a session, then runs `use` with it. The runner checks, creates,
 * and sets up the worktree in one operation, and it removes the worktree again after its own
 * failure. When `use` fails, the runner removes the worktree again in one more operation.
 */
export const withRestoredWorkspaceSessionWorktree = <A, E>(
  dependencies: WorkspaceSessionTargetDependencies,
  owner: WorkspaceSessionRefInput,
  config: RestoreConfig,
  target: WorktreeTarget,
  targetBranch: GitTargetBranch,
  use: (target: WorktreeTarget) => Effect.Effect<A, E>,
  runnerId?: string,
): Effect.Effect<A, E | HostError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const branchName = target.branchName;
      if (branchName === null)
        return yield* new HostValidationError({
          field: "branchName",
          message: "Cannot restore a removed worktree without a branch.",
        });
      const worktree = {
        ...protectedBranchOf(config),
        workingDirectory: target.workingDirectory,
        branch: branchName,
      };
      const fetchRemote = targetBranch.remote?.trim() || null;
      const targetName = canonicalTargetBranch(targetBranch);
      const restored = yield* restore(
        dependencies.worktreeStart
          .restoreWorkspace({
            ...worktree,
            workspaceId: owner.workspaceId,
            sessionId: owner.sessionId,
            startPoint: targetBranchRef(targetBranch),
            fetchRemote,
            targetBranchName: targetName,
            copyPaths: config.worktreeCopyPaths,
            actions: config.actions,
            ...(Object.keys(config.environment).length && { environment: config.environment }),
          })
          .pipe(
            Effect.catch((failure) =>
              Effect.gen(function* () {
                const isFetchFailure =
                  failure instanceof HostOperationError &&
                  failure.operation === WORKTREE_TARGET_FETCH_OPERATION;
                const isMissingTarget =
                  failure instanceof HostValidationError && failure.field === "targetBranch";
                if (!isFetchFailure && !isMissingTarget) return yield* Effect.fail(failure);
                const runner = yield* resolveRunnerLabel(dependencies.runners, runnerId);
                const repository = formatRepositoryLabel(config.repoPath, config.workspaceName);
                const context = {
                  runner,
                  repository,
                  repoPath: config.repoPath,
                  target: targetName,
                  remote: fetchRemote,
                };
                return yield* Effect.fail(
                  isFetchFailure
                    ? worktreeTargetFetchFailure(context, failure)
                    : worktreeTargetMissingError(context),
                );
              }),
            ),
          ),
      );
      const result = yield* Effect.exit(use({ ...target, worktreeState: "present" }));
      if (Exit.isSuccess(result)) return result.value;
      yield* dependencies.worktreeStart.rollbackRestoredWorkspace({
        ...worktree,
        terminalIds: restored.terminalIds,
        startFailure: Cause.pretty(result.cause),
      });
      return yield* Effect.failCause(result.cause);
    }),
  );
