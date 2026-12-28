import type {
  ImplementationResetRequest,
  ResetSessionsRequest,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { checkoutBranch, targetBranchName } from "../../../domain/task";
import { HostValidationError } from "../../../effect/host-errors";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineGitPort } from "../../../ports/git-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import type { RunnerTaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { WorktreeLocations } from "../worktrees/worktree-locations";
import {
  listRelatedTaskBranches,
  requireRemovableTaskBranches,
} from "../../tasks/support/task-branch-tips";
import {
  loadTaskTargetBranch,
  resolveTaskWorktreeStartPoint,
} from "../../tasks/support/task-branches";
import {
  collectManagedTaskWorktreePaths,
  collectSessionsUsingCanonicalWorktree,
} from "./task-cleanup-machine-paths";
import { cleanupSessionDirectories } from "../../tasks/support/task-cleanup-roles";

// The reads of Reset Implementation on the machine of the checkout. The runner answers
// `taskCleanup.readResetSessions` and `taskCleanup.inspectImplementationReset` with them.

/** The machine ports of the reads of Reset Implementation. */
export type ImplementationResetMachinePorts = {
  gitPort: MachineGitPort;
  filesystem: Pick<FilesystemPort, "exists">;
  worktreeFiles: Pick<MachineWorktreeFilePort, "countLeftoverFiles">;
  branchClaims: Pick<RunnerTaskBranchClaimsPort, "readTask">;
  /** Resolves the task worktree of the reset on this runner. */
  locations: Pick<WorktreeLocations, "taskWorktree" | "canonicalTaskWorktreeOf">;
};

/** The worktree paths without the canonical worktree, which Reset Implementation keeps. */
const withoutWorktree = (worktreePaths: string[], keptWorktree: string): string[] => {
  const kept = normalizePathForComparison(keptWorktree);
  return worktreePaths.filter((path) => normalizePathForComparison(path) !== kept);
};

/**
 * The sessions that a Reset Implementation stops, the canonical task worktree, its real path, and
 * the managed worktree base of the task worktree.
 */
export const readResetSessionsOnMachine = (
  ports: Pick<
    ImplementationResetMachinePorts,
    "gitPort" | "filesystem" | "worktreeFiles" | "locations"
  >,
  { workspaceId, taskId, resetRoles, sessions }: ResetSessionsRequest,
) =>
  Effect.gen(function* () {
    const { worktreeBase, worktreePath } = yield* ports.locations.taskWorktree(workspaceId, taskId);
    const read = yield* collectSessionsUsingCanonicalWorktree(
      ports,
      resetRoles,
      sessions,
      worktreePath,
    );
    return { ...read, worktreeBase, taskWorktreePath: worktreePath };
  });

/**
 * The task worktree that the reset keeps and restores. Its branch must be a task branch: the reset
 * hard-resets it to the start point of the task.
 */
const resolveCanonicalTarget = (
  gitPort: MachineGitPort,
  { task, defaultTargetBranch }: Pick<ImplementationResetRequest, "task" | "defaultTargetBranch">,
  repoPath: string,
  canonicalWorktreePath: string,
  worktreePath: string,
) =>
  Effect.gen(function* () {
    const currentBranch = yield* gitPort.getCurrentBranch(worktreePath);
    const branch = currentBranch.name?.trim();
    if (!branch || currentBranch.detached) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "taskId",
          message: `Cannot reset implementation because canonical worktree ${canonicalWorktreePath} is detached or has no active branch.`,
          details: { repoPath, taskId: task.id, canonicalWorktreePath },
        }),
      );
    }
    const config = { defaultTargetBranch };
    const { branch: targetBranch } = yield* loadTaskTargetBranch(config, { task, repoPath });
    // The reset keeps this worktree and hard-resets its branch, so the branch must not be the
    // target branch. The branch of the task worktree is the task branch, whatever its name.
    if (branch === checkoutBranch(targetBranch)) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "taskId",
          message: `Cannot reset implementation because canonical worktree ${canonicalWorktreePath} is on the target branch ${branch}. Check out the task branch or reset the task.`,
          details: { repoPath, taskId: task.id, canonicalWorktreePath, actualBranch: branch },
        }),
      );
    }
    const { reference: restoreReference } = yield* resolveTaskWorktreeStartPoint(gitPort, config, {
      task,
      repoPath,
    });
    return { branch, restoreReference, worktreePath, taskWorktreePath: canonicalWorktreePath };
  });

/**
 * The worktrees of the reset roles, with an existing canonical worktree, and the worktrees that the
 * reset removes: each one except the canonical worktree, which the reset keeps.
 */
export const collectImplementationResetWorktrees = (
  ports: Pick<
    ImplementationResetMachinePorts,
    "gitPort" | "filesystem" | "worktreeFiles" | "locations"
  >,
  repoPath: string,
  input: ResetSessionsRequest,
) =>
  Effect.gen(function* () {
    const { canonicalRealPath, stoppedSessions, worktreeBase, taskWorktreePath } =
      yield* readResetSessionsOnMachine(ports, input);
    const worktreePaths = yield* collectManagedTaskWorktreePaths(
      ports,
      repoPath,
      [
        {
          taskId: input.taskId,
          taskWorktreePath,
          sessionDirectories: cleanupSessionDirectories(input.sessions, new Set(input.resetRoles)),
        },
      ],
      "reset implementation",
    );
    const removedWorktreePaths =
      canonicalRealPath === null
        ? worktreePaths
        : withoutWorktree(worktreePaths, canonicalRealPath);
    return {
      canonicalRealPath,
      worktreeBase,
      taskWorktreePath,
      stoppedSessions,
      worktreePaths,
      removedWorktreePaths,
    };
  });

/**
 * Reads the targets of a Reset Implementation: the sessions that it stops, its worktrees, the
 * branches that it deletes, and the task worktree that it keeps and restores.
 */
export const inspectImplementationResetOnMachine = (
  ports: ImplementationResetMachinePorts,
  input: ImplementationResetRequest,
) =>
  Effect.gen(function* () {
    const { gitPort, branchClaims, locations } = ports;
    const { workspaceId, taskId } = input;
    const repoPath = yield* gitPort.canonicalizePath(input.checkoutRepoPath);
    const { canonicalRealPath, worktreeBase, taskWorktreePath, ...worktrees } =
      yield* collectImplementationResetWorktrees(ports, repoPath, input);
    const claimed = yield* branchClaims.readTask({ workspaceId, taskId });
    const worktreePath = yield* locations.canonicalTaskWorktreeOf(worktreeBase, taskId);
    const branchNames = yield* requireRemovableTaskBranches(
      yield* listRelatedTaskBranches(gitPort, repoPath, input.branchPrefix, {
        taskId,
        branchClaims: claimed,
        worktreePath,
        targetBranch: targetBranchName(input.task, input.defaultTargetBranch),
      }),
      worktrees.worktreePaths,
      { repoPath, taskId, operationLabel: "reset implementation" },
    );
    const canonicalTarget =
      canonicalRealPath === null
        ? null
        : yield* resolveCanonicalTarget(
            gitPort,
            input,
            repoPath,
            taskWorktreePath,
            canonicalRealPath,
          );
    return {
      ...worktrees,
      repoPath,
      canonicalTarget,
      branchNames: canonicalTarget
        ? branchNames.filter((branch) => branch !== canonicalTarget.branch)
        : branchNames,
    };
  });
