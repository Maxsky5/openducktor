import {
  backgroundStep,
  updateBackgroundOperation,
} from "../operation-progress/background-operation-progress";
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
import {
  validateWorkspaceSessionTarget,
  type WorkspaceSessionTargetDependencies,
} from "./workspace-session-target";
import {
  runWorkspaceSessionWorktreeActions,
  stopWorktreeActionTerminals,
} from "./workspace-session-worktree-actions";

type WorktreeTarget = Extract<WorkspaceSessionExecutionTarget, { kind: "local_worktree" }>;

/** The settings of an archive that removes a worktree: the default target is protected. */
type ArchiveConfig = Pick<RepoConfig, "repoPath" | "defaultTargetBranch">;
/** The settings of a worktree that a restore creates again. A failed restore removes it again. */
type RestoreConfig = ArchiveConfig & Pick<RepoConfig, "worktreeCopyPaths" | "actions">;

/** The archive preview of the worktree itself. The caller adds the owners. */
type WorktreeArchivePreview = Omit<WorkspaceSessionArchivePreview, "sharedWith" | "taskOwners">;

const validateRemovableBranch = (
  { git }: WorkspaceSessionTargetDependencies,
  config: ArchiveConfig,
  branchName: string | null,
): Effect.Effect<void, HostError> =>
  Effect.gen(function* () {
    const checkout = yield* git.getCurrentBranch(config.repoPath);
    if (
      branchName !== null &&
      (branchName === checkoutBranch(config.defaultTargetBranch) || branchName === checkout.name)
    ) {
      return yield* new HostValidationError({
        field: "removeWorktree",
        message: `Cannot delete protected branch ${branchName}. Turn off worktree removal to archive this session.`,
      });
    }
  });

export const readWorkspaceSessionArchivePreview = (
  dependencies: WorkspaceSessionTargetDependencies,
  config: ArchiveConfig,
  target: WorktreeTarget,
): Effect.Effect<WorktreeArchivePreview, HostError> =>
  Effect.gen(function* () {
    const { git, settingsConfig } = dependencies;
    if (target.workingDirectory === config.repoPath) {
      return yield* new HostValidationError({
        field: "workingDirectory",
        message: "Cannot remove the repository checkout as a session worktree.",
      });
    }
    const worktreeExists = yield* settingsConfig.pathExists(target.workingDirectory);
    if (!worktreeExists) {
      yield* validateRemovableBranch(dependencies, config, target.branchName);
      return {
        branchName: target.branchName,
        worktreeExists: false,
        hasUncommittedChanges: false,
      };
    }
    yield* validateWorkspaceSessionTarget(dependencies, config.repoPath, target);
    const current = yield* git.getCurrentBranch(target.workingDirectory);
    if (current.detached || !current.name) {
      return yield* new HostValidationError({
        field: "removeWorktree",
        message:
          "This worktree has detached HEAD. Turn off worktree removal to archive this session.",
      });
    }
    yield* validateRemovableBranch(dependencies, config, current.name);
    const changes = yield* git.getStatus(target.workingDirectory);
    return {
      branchName: current.name,
      worktreeExists: true,
      hasUncommittedChanges: changes.length > 0,
    };
  });

export const removeWorkspaceSessionWorktree = (
  dependencies: WorkspaceSessionTargetDependencies,
  config: ArchiveConfig,
  target: WorktreeTarget,
  worktreePath: string,
) =>
  Effect.gen(function* () {
    const { git } = dependencies;
    const { repoPath } = config;
    if (target.branchName === null)
      return yield* new HostValidationError({
        field: "branchName",
        message: "Cannot remove a detached worktree. Turn off worktree removal.",
      });
    yield* validateRemovableBranch(dependencies, config, target.branchName);
    const aliasRemoval =
      target.workingDirectory === worktreePath
        ? null
        : yield* dependencies.worktreeFiles.prepareWorktreeAliasRemoval(
            target.workingDirectory,
            worktreePath,
          );
    // An explicit archive retry can finish a previous partial cleanup.
    const registered = yield* git.isRegisteredWorktree(repoPath, worktreePath);
    if (registered || aliasRemoval) {
      yield* backgroundStep(
        { id: "worktrees", label: "Remove worktree" },
        Effect.gen(function* () {
          if (registered) {
            const current = yield* git.getCurrentBranch(worktreePath);
            if (current.detached || current.name !== target.branchName)
              return yield* new HostValidationError({
                field: "branchName",
                message: "The worktree branch changed. Reopen Archive session to confirm it.",
              });
            yield* git.removeWorktree(repoPath, worktreePath, true);
            yield* updateBackgroundOperation((progress) =>
              progress.addResource("worktrees", {
                kind: "worktree",
                value: worktreePath,
                state: "removed",
              }),
            );
          }
          if (aliasRemoval) yield* aliasRemoval.remove;
        }),
      );
    }
    if (yield* git.referenceExists(repoPath, `refs/heads/${target.branchName}`)) {
      yield* backgroundStep(
        { id: "branches", label: "Delete local branch" },
        git.deleteLocalBranch(repoPath, target.branchName, true),
      );
    }
    return { ...target, worktreeState: "removed" as const };
  });

export const withRestoredWorkspaceSessionWorktree = <A, E>(
  dependencies: WorkspaceSessionTargetDependencies,
  owner: WorkspaceSessionRefInput,
  config: RestoreConfig,
  target: WorktreeTarget,
  targetBranch: GitTargetBranch,
  use: (target: WorktreeTarget) => Effect.Effect<A, E>,
): Effect.Effect<A, E | HostError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { git, settingsConfig, worktreeFiles } = dependencies;
      const { repoPath } = config;
      const branchName = target.branchName;
      if (branchName === null)
        return yield* new HostValidationError({
          field: "branchName",
          message: "Cannot restore a removed worktree without a branch.",
        });
      if (
        (yield* settingsConfig.pathExists(target.workingDirectory)) ||
        (yield* git.isRegisteredWorktree(repoPath, target.workingDirectory))
      ) {
        return yield* new HostValidationError({
          field: "workingDirectory",
          message: `Cannot restore into an existing worktree or directory: ${target.workingDirectory}. Move it before retrying.`,
        });
      }
      if (yield* git.referenceExists(repoPath, `refs/heads/${target.branchName}`)) {
        return yield* new HostValidationError({
          field: "branchName",
          message: `Cannot restore because branch ${target.branchName} already exists. Rename it before retrying.`,
        });
      }
      const startPoint = targetBranchRef(targetBranch);
      if (!(yield* git.referenceExists(repoPath, startPoint))) {
        return yield* new HostValidationError({
          field: "targetBranch",
          message: `Target branch ${canonicalTargetBranch(targetBranch)} is unavailable. Fetch it, or choose another target branch for this session.`,
        });
      }
      let acquired = false;
      const actionRun = dependencies.worktreeActions.createRun({
        worktreePath: target.workingDirectory,
        branch: branchName,
      });
      const result = yield* Effect.exit(
        Effect.gen(function* () {
          yield* git
            .createWorktree(repoPath, target.workingDirectory, branchName, true, startPoint)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new HostOperationError({
                    operation: "workspaceSession.restore.acquire",
                    message: `Git did not confirm worktree creation at ${target.workingDirectory} for branch ${target.branchName}. Inspect the directory and branch before retrying. No automatic cleanup ran.\n${cause.message}`,
                    cause,
                  }),
              ),
            );
          acquired = true;
          yield* restore(
            Effect.gen(function* () {
              yield* worktreeFiles.copyConfiguredPaths(
                repoPath,
                target.workingDirectory,
                config.worktreeCopyPaths,
              );
              yield* runWorkspaceSessionWorktreeActions(actionRun, {
                owner,
                repoPath,
                actions: config.actions,
              });
              yield* validateWorkspaceSessionTarget(dependencies, repoPath, target);
            }),
          );
          return yield* use({ ...target, worktreeState: "present" });
        }),
      );
      if (Exit.isSuccess(result)) return result.value;
      if (!acquired) return yield* Effect.failCause(result.cause);
      yield* stopWorktreeActionTerminals(actionRun, {
        operation: "workspaceSession.restore.cleanup",
        message: `Workspace Session restore failed: ${Cause.pretty(result.cause)}`,
      });
      const cleanup = yield* Effect.exit(
        removeWorkspaceSessionWorktree(dependencies, config, target, target.workingDirectory),
      );
      if (Exit.isFailure(cleanup)) {
        return yield* new HostOperationError({
          operation: "workspaceSession.restore.cleanup",
          message: `Workspace Session restore failed: ${Cause.pretty(result.cause)}\nGit cleanup also failed: ${Cause.pretty(cleanup.cause)}`,
          cause: { restore: result.cause, cleanup: cleanup.cause },
        });
      }
      return yield* Effect.failCause(result.cause);
    }),
  );
