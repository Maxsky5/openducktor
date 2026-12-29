import type { RemovedWorktreesRequest } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { errorMessage, HostOperationError, HostValidationError } from "../../../effect/host-errors";
import type { MachineGitPort } from "../../../ports/git-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { RunnerTaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import type { WorktreeHooksPort } from "../../../ports/worktree-hooks-port";
import {
  type RemoveWorktreeAndFilesystemPathInput,
  readWorktreeLeftover,
  removeWorktreeAndFilesystemPath,
} from "../../git/worktree-removal";
import { createWorktreeOwnerPaths } from "./worktree-owner-paths";
import type { WorktreeLocations } from "../worktrees/worktree-locations";
import {
  createLocalTaskWorktreeReads,
  existingTaskWorktree,
  locateExistingTaskWorktree,
} from "./task-worktree-reads";
import { deleteTaskBranch, deleteTaskBranchInGit, restoreTaskBranch } from "./task-branch-claims";
import { listRelatedTaskBranches, taskCheckout } from "../../tasks/support/task-branch-tips";
import {
  collectImplementationResetWorktrees,
  inspectImplementationResetOnMachine,
  readResetSessionsOnMachine,
} from "./implementation-reset-machine";
import {
  collectCloseWorktreePaths,
  collectManagedTaskWorktreePaths,
  findCleanupTargetIn,
  removesCleanupTarget,
} from "./task-cleanup-machine-paths";
import { runBeforeWorktreeRemovalScript } from "./workflow-hooks";

/**
 * The worktrees that a Delete, a Reset Task, a Close, or a Reset Implementation removes, in removal
 * order. A Delete collects the worktrees of all its tasks in one list.
 */
const previewRemovedWorktreePaths = (
  {
    gitPort,
    filesystem,
    worktreeFiles,
    locations,
  }: Pick<TaskCleanupMachinePorts, "gitPort" | "filesystem" | "worktreeFiles" | "locations">,
  { workspaceId, repoPath, removal }: RemovedWorktreesRequest,
) =>
  Effect.gen(function* () {
    const machinePaths = { gitPort, filesystem, worktreeFiles };
    /** The managed targets of the tasks, with the task worktree that the runner resolves. */
    const managedTargets = (
      tasks: ReadonlyArray<{ taskId: string; sessionDirectories: string[] }>,
    ) =>
      locations.managedBase(workspaceId).pipe(
        Effect.map((worktreeBase) =>
          tasks.map((target) => ({
            ...target,
            taskWorktreePath: locations.bases.taskWorktree(worktreeBase, target.taskId),
          })),
        ),
      );
    if (removal.kind === "delete")
      return yield* collectManagedTaskWorktreePaths(
        machinePaths,
        repoPath,
        yield* managedTargets(removal.tasks),
        "delete",
      );
    if (removal.kind === "reset_implementation") {
      const paths = yield* Effect.forEach(removal.tasks, (target) =>
        collectImplementationResetWorktrees({ ...machinePaths, locations }, repoPath, target).pipe(
          Effect.map(({ removedWorktreePaths }) => removedWorktreePaths),
        ),
      );
      return paths.flat();
    }
    if (removal.kind === "reset_task") {
      const paths = yield* Effect.forEach(yield* managedTargets(removal.tasks), (target) =>
        collectManagedTaskWorktreePaths(machinePaths, repoPath, [target], "reset task"),
      );
      return paths.flat();
    }
    const paths = yield* Effect.forEach(removal.tasks, ({ taskId, readTaskWorktree, ...target }) =>
      collectCloseWorktreePaths(
        machinePaths,
        repoPath,
        { id: taskId },
        target.sessionDirectories.map((workingDirectory) => ({ workingDirectory })),
        readTaskWorktree
          ? locateExistingTaskWorktree(
              { filesystem, locations },
              { workspaceId, taskId },
              () => repoPath,
            )
          : Effect.succeed(null),
      ),
    );
    return paths.flat();
  });

/** The machine ports of a task cleanup: the ports of the runner of the checkout. */
export type TaskCleanupMachinePorts = {
  gitPort: MachineGitPort;
  filesystem: Pick<FilesystemPort, "canonicalize" | "exists" | "join">;
  worktreeFiles: MachineWorktreeFilePort;
  /** Runs the before worktree removal commands. */
  worktreeHooks: WorktreeHooksPort;
  branchClaims: Pick<RunnerTaskBranchClaimsPort, "claim" | "readTask" | "release">;
  /** The worktree locations of the workspaces of this runner. */
  locations: WorktreeLocations;
};

/**
 * Runs the machine part of task cleanup with the ports of this machine. The runner answers the
 * `taskCleanup.*` operations with it.
 */
export const createLocalTaskCleanup = ({
  gitPort,
  filesystem,
  worktreeFiles,
  worktreeHooks,
  branchClaims,
  locations,
}: TaskCleanupMachinePorts): TaskCleanupPort => {
  const machinePaths = { gitPort, filesystem, worktreeFiles };
  /**
   * Removes one task worktree. Each task cleanup removes a worktree here, so the before worktree
   * removal script runs in every existing worktree right before its removal. A failed command keeps
   * the worktree and fails the cleanup. The rest of an incomplete removal gets no script, because
   * the script ran before that removal. Git cannot remove it, so `force` lets the shared removal
   * delete the folder. Without `force`, its files stay, as the uncommitted files of a worktree do.
   */
  const removeTaskWorktree = (
    {
      beforeWorktreeRemoval: commands,
      environment,
    }: Pick<
      import("@openducktor/contracts/runner-link").TaskWorktreeRemoval,
      "beforeWorktreeRemoval" | "environment"
    >,
    input: RemoveWorktreeAndFilesystemPathInput,
  ) =>
    Effect.gen(function* () {
      const worktreePath = worktreeFiles.resolveWorktreePath(input.repoPath, input.worktreePath);
      const exists = yield* filesystem.exists(worktreePath);
      const leftover = exists
        ? yield* readWorktreeLeftover(machinePaths, input.repoPath, worktreePath)
        : null;
      if (leftover !== null && leftover.fileCount > 0 && !input.force) {
        return yield* new HostValidationError({
          message: `Git no longer tracks the task folder ${worktreePath}, and it still contains files. Use Close Task to delete the folder or to keep it.`,
          details: { repoPath: input.repoPath, worktreePath },
        });
      }
      if (exists && leftover === null) {
        yield* runBeforeWorktreeRemovalScript(
          { commands, environment, worktreeHooks },
          worktreePath,
        );
      }
      return yield* removeWorktreeAndFilesystemPath(
        { gitPort, filesystem, worktreeFiles },
        { ...input, force: input.force || leftover !== null },
      );
    });
  return {
    ...createLocalTaskWorktreeReads(filesystem, locations),
    readResetSessions: (input) =>
      readResetSessionsOnMachine({ ...machinePaths, locations }, input).pipe(
        Effect.map(({ stoppedSessions }) => ({ stoppedSessions })),
      ),
    inspectImplementationReset: (input) =>
      inspectImplementationResetOnMachine({ ...machinePaths, branchClaims, locations }, input),
    previewRemovedWorktrees: (input) =>
      previewRemovedWorktreePaths({ ...machinePaths, locations }, input).pipe(
        Effect.flatMap((paths) =>
          Effect.forEach(paths, (path) =>
            Effect.gen(function* () {
              if (!(yield* filesystem.exists(path))) return { path, exists: false };
              const leftover = yield* readWorktreeLeftover(machinePaths, input.repoPath, path);
              return leftover === null
                ? { path, exists: true }
                : { path, exists: true, leftoverFileCount: leftover.fileCount };
            }),
          ),
        ),
      ),
    ...createWorktreeOwnerPaths({ worktreeFiles, filesystem, locations }),
    readTaskWorktrees: ({ workspaceId, tasks }) =>
      Effect.all({
        managedWorktreeBase: locations.managedBase(workspaceId),
        taskWorktrees: locations.taskWorktrees(tasks),
      }),
    readTaskCheckout: ({ workspaceId, taskId }) =>
      Effect.all({
        worktreePath: locations.canonicalTaskWorktree(workspaceId, taskId),
        branchClaims: branchClaims
          .readTask({ workspaceId, taskId })
          .pipe(Effect.map((claims) => [...claims])),
      }),
    inspect: (input) =>
      Effect.gen(function* () {
        const { workspaceId, taskId, worktrees } = input;
        // A close reads the task worktree, so its task ID must name one folder.
        const location =
          worktrees.kind === "close"
            ? yield* locations.requireTaskWorktree(workspaceId, taskId)
            : yield* locations.taskWorktree(workspaceId, taskId);
        const repoPath = yield* gitPort.canonicalizePath(input.checkoutRepoPath);
        const worktreePaths =
          worktrees.kind === "close"
            ? yield* collectCloseWorktreePaths(
                machinePaths,
                repoPath,
                { id: taskId },
                worktrees.sessionDirectories.map((workingDirectory) => ({ workingDirectory })),
                existingTaskWorktree(filesystem, {
                  workspaceId,
                  taskId,
                  worktreePath: location.worktreePath,
                  repoPath: input.checkoutRepoPath,
                }),
              )
            : yield* collectManagedTaskWorktreePaths(
                machinePaths,
                repoPath,
                [
                  {
                    taskId,
                    taskWorktreePath: location.worktreePath,
                    sessionDirectories: worktrees.sessionDirectories,
                  },
                ],
                worktrees.operationLabel,
              );
        const canonicalTaskWorktree = yield* locations.canonicalTaskWorktreeOf(
          location.worktreeBase,
          taskId,
        );
        const claimed = yield* branchClaims.readTask({ workspaceId, taskId });
        const checkout = taskCheckout(
          canonicalTaskWorktree,
          { id: taskId, branchClaims: claimed },
          input.targetBranch,
        );
        const relatedBranches = yield* listRelatedTaskBranches(
          gitPort,
          repoPath,
          input.branchPrefix,
          checkout,
        );
        return { repoPath, worktreePaths, relatedBranches };
      }),
    removeWorktrees: (input, events) =>
      Effect.gen(function* () {
        const managedWorktreeBasePath = yield* locations.managedBase(input.workspaceId);
        yield* Effect.forEach(
          input.worktreePaths,
          (worktreePath) =>
            removeTaskWorktree(input, {
              repoPath: input.repoPath,
              worktreePath,
              force: input.force,
              managedWorktreeBasePath,
              missingOutsideManagedRootPathPolicy: "skip",
              onGitRemoved: () => events.onGitRemoved(worktreePath),
            }).pipe(Effect.map((removed) => events.onFinished(worktreePath, removed))),
          { discard: true },
        );
      }),
    restoreTaskWorktree: ({ worktreePath, reference }) =>
      gitPort.restoreWorktreeToReference(worktreePath, reference),
    deleteBranches: ({ workspaceId, repoPath, branchNames, keepTips }, onDeleted) =>
      Effect.gen(function* () {
        const deleted: string[] = [];
        const deletes = yield* Effect.result(
          Effect.forEach(
            branchNames,
            (branchName, index) =>
              deleteTaskBranchInGit(gitPort, repoPath, branchName, {
                force: true,
                keepTip: keepTips,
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
                Effect.map((tip) => {
                  deleted.push(branchName);
                  onDeleted({ name: branchName, tip });
                }),
              ),
            { discard: true },
          ),
        );
        // One write drops the claims of the deleted branches, also after a failed delete.
        if (deleted.length > 0) yield* branchClaims.release({ workspaceId, branchNames: deleted });
        if (deletes._tag === "Failure") return yield* Effect.fail(deletes.failure);
      }),
    restoreBranches: ({ workspaceId, taskId, repoPath, branches }) =>
      Effect.forEach(branches, (branch) =>
        Effect.result(
          restoreTaskBranch({ gitPort, branchClaims }, { workspaceId, repoPath, taskId }, branch),
        ).pipe(
          Effect.map((restored) =>
            restored._tag === "Failure"
              ? [{ ...branch, message: errorMessage(restored.failure) }]
              : [],
          ),
        ),
      ).pipe(Effect.map((unrestored) => unrestored.flat())),
    findMergedCloseTarget: (input) =>
      Effect.gen(function* () {
        const taskWorktreePath = yield* locateExistingTaskWorktree(
          { filesystem, locations },
          input,
          () => input.checkoutRepoPath,
        );
        const cleanupTarget =
          (yield* findCleanupTargetIn(
            machinePaths,
            input.repoPath,
            [...(taskWorktreePath === null ? [] : [taskWorktreePath]), ...input.sessionDirectories],
            input.sourceBranch,
          )) ?? null;
        const removesTarget = yield* removesCleanupTarget(
          machinePaths,
          input.repoPath,
          cleanupTarget,
        );
        return { cleanupTarget, removesTarget };
      }),
    removeMergedCloseState: (input) =>
      Effect.gen(function* () {
        const { workspaceId, repoPath, worktreePath, sourceBranch } = input;
        if (
          worktreePath !== null &&
          (yield* removesCleanupTarget(machinePaths, repoPath, worktreePath))
        ) {
          yield* removeTaskWorktree(input, {
            force: false,
            missingOutsideManagedRootPathPolicy: "fail",
            repoPath,
            worktreePath,
            managedWorktreeBasePath: yield* locations.managedBase(workspaceId),
          });
        }
        const sourceBranchExists = (yield* gitPort.listBranches(repoPath)).some(
          (branch) => !branch.isRemote && branch.name === sourceBranch,
        );
        if (!sourceBranchExists) {
          return;
        }
        const forceDelete = !(yield* gitPort.isAncestor(
          repoPath,
          sourceBranch,
          input.targetBranch,
        ));
        yield* deleteTaskBranch(
          { gitPort, branchClaims },
          { workspaceId, repoPath },
          sourceBranch,
          { force: forceDelete },
        );
      }),
  };
};
