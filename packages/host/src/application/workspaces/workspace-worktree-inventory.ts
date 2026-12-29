import { CurrentRunner } from "../../ports/runner-registry-port";
import { checkoutForRunner, type RepoConfig, type WorkspaceRecord } from "@openducktor/contracts";
import { pathStartsWith } from "@openducktor/path-support";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../domain/path-comparison";
import { HostValidationError } from "../../effect/host-errors";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { TaskBranchClaimsPort } from "../../ports/task-branch-claims-port";
import type { GitPort, GitPortError } from "../../ports/git-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { TaskCleanupPort } from "../../ports/task-cleanup-port";
import type {
  TaskStoreError,
  TaskStorePort,
  TaskOwnershipReader,
} from "../../ports/task-repository-ports";
import { ownsTaskBranch } from "../tasks/support/task-branch-ownership";
import type { WorkspaceSettingsError, WorkspaceSettingsService } from "./workspace-settings-model";

export type WorkspaceWorktreeInventoryError =
  | GitPortError
  | HostValidationError
  | TaskStoreError
  | WorkspaceSettingsError;

export type WorkspaceWorktreeInventoryDependencies = {
  gitPort: Pick<GitPort, "canonicalizePath" | "listWorktrees">;
  filesystem: Pick<FilesystemPort, "exists">;
  /** Resolves the managed worktree base and the task worktrees on the runner of the checkout. */
  taskWorktrees: Pick<TaskCleanupPort, "readTaskWorktrees">;
  taskStore: Pick<TaskStorePort, "listTaskIds" | "listAgentSessionsForTasks">;
  branchClaims: Pick<TaskBranchClaimsPort, "list">;
  taskOwnership: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
  workspaceSettingsService: Pick<WorkspaceSettingsService, "getWorkspaceCatalog">;
};

/**
 * The managed worktree base of a workspace and the task worktree of each task, as the runner of the
 * checkout resolves them in one call.
 */
const readTaskWorktrees = (
  dependencies: Pick<WorkspaceWorktreeInventoryDependencies, "taskWorktrees">,
  workspaceId: string,
  tasks: ReadonlyArray<{ workspaceId: string; taskId: string }>,
) =>
  dependencies.taskWorktrees.readTaskWorktrees({
    workspaceId,
    tasks: tasks.map((task) => ({ workspaceId: task.workspaceId, taskId: task.taskId })),
  });

const branchMatchesTaskId = (branchName: string, taskId: string): boolean => {
  const branchLeaf = branchName.slice(branchName.lastIndexOf("/") + 1);
  return branchLeaf === taskId || branchLeaf.startsWith(`${taskId}-`);
};

export const collectWorkspaceTaskWorktreePaths = (
  dependencies: WorkspaceWorktreeInventoryDependencies,
  repoConfig: RepoConfig,
  pendingWorktreePath: string | null = null,
) =>
  Effect.gen(function* () {
    const { workspaceId } = repoConfig;
    const { repoPath, runnerId } = yield* requireCheckout(repoConfig);
    const taskIds = yield* dependencies.taskStore.listTaskIds({ workspaceId, runnerId });
    const claimsByTask = new Map(
      (yield* dependencies.branchClaims.list({ workspaceId })).map(({ taskId, branchClaims }) => [
        taskId,
        branchClaims,
      ]),
    );
    const tasks = taskIds.map((taskId) => ({
      taskId,
      branchClaims: claimsByTask.get(taskId) ?? [],
    }));
    const sessionsByTask =
      taskIds.length === 0
        ? []
        : yield* dependencies.taskStore.listAgentSessionsForTasks({ workspaceId, taskIds });
    const [{ managedWorktreeBase: managedWorktreeBasePath, taskWorktrees }, catalog] =
      yield* Effect.all(
        [
          readTaskWorktrees(
            dependencies,
            workspaceId,
            taskIds.map((taskId) => ({ workspaceId, taskId })),
          ),
          dependencies.workspaceSettingsService.getWorkspaceCatalog(),
        ],
        { concurrency: 2 },
      );
    const completeWorkspaces = [...catalog.openWorkspaces, ...catalog.closedWorkspaces];
    const otherWorkspaces = [
      ...completeWorkspaces,
      ...catalog.incompleteRemovals.map((removal) => removal.workspace),
    ].filter((workspace) => workspace.workspaceId !== workspaceId);
    // Workspaces without a checkout have no folder on this runner.
    const otherCheckouts = otherWorkspaces.flatMap((workspace) => {
      const checkout = checkoutForRunner(workspace, runnerId);
      return checkout ? [{ workspace, checkout }] : [];
    });
    const otherWorkspacePaths = new Set(
      otherCheckouts.map(({ checkout }) => normalizePathForComparison(checkout.repoPath)),
    );
    const overlapsOtherWorkspace = (candidatePath: string): boolean =>
      otherCheckouts.some(
        ({ checkout }) =>
          pathStartsWith(candidatePath, checkout.repoPath) ||
          pathStartsWith(checkout.repoPath, candidatePath),
      );
    const sharedBaseWorkspaces = otherCheckouts.flatMap(({ workspace, checkout }) =>
      checkout.effectiveWorktreeBasePath !== null &&
      normalizePathForComparison(checkout.effectiveWorktreeBasePath) ===
        normalizePathForComparison(managedWorktreeBasePath)
        ? [workspace]
        : [],
    );
    const otherWorkspaceClaims =
      sharedBaseWorkspaces.length === 0
        ? new Set<string>()
        : yield* collectWorkspaceClaims(dependencies, workspaceId, sharedBaseWorkspaces);

    const candidates = new Map<string, { path: string; taskId: string | null }>();
    if (pendingWorktreePath !== null) {
      candidates.set(normalizePathForComparison(pendingWorktreePath), {
        path: pendingWorktreePath,
        taskId: null,
      });
    }
    for (const { taskId, worktreePath } of taskWorktrees) {
      candidates.set(normalizePathForComparison(worktreePath), { path: worktreePath, taskId });
    }
    for (const record of sessionsByTask) {
      for (const session of record.agentSessions) {
        const workingDirectory = session.workingDirectory.trim();
        if (workingDirectory) {
          candidates.set(normalizePathForComparison(workingDirectory), {
            path: workingDirectory,
            taskId: record.taskId,
          });
        }
      }
    }

    const inventory = yield* dependencies.gitPort.listWorktrees(repoPath);
    const previousPrefixTaskPaths = new Set<string>();
    for (const worktree of inventory) {
      const { branch } = worktree;
      if (branch === null) continue;
      const taskId = tasks.find((task) =>
        ownsTaskBranch(repoConfig.branchPrefix, task, branch),
      )?.taskId;
      if (taskId) {
        candidates.set(normalizePathForComparison(worktree.worktreePath), {
          path: worktree.worktreePath,
          taskId,
        });
      } else if (taskIds.some((candidate) => branchMatchesTaskId(branch, candidate))) {
        previousPrefixTaskPaths.add(normalizePathForComparison(worktree.worktreePath));
      }
    }
    const inventoryPaths = new Set(
      inventory.map((worktree) => normalizePathForComparison(worktree.worktreePath)),
    );
    const repoPathComparison = normalizePathForComparison(repoPath);
    const seen = new Set<string>();
    const worktreePaths: string[] = [];

    for (const [candidateComparison, candidate] of candidates) {
      if (
        candidateComparison === repoPathComparison ||
        otherWorkspacePaths.has(candidateComparison) ||
        otherWorkspaceClaims.has(candidateComparison) ||
        overlapsOtherWorkspace(candidate.path)
      ) {
        continue;
      }
      if (!(yield* dependencies.filesystem.exists(candidate.path))) {
        continue;
      }
      const canonicalPath = yield* dependencies.gitPort.canonicalizePath(candidate.path);
      const canonicalComparison = normalizePathForComparison(canonicalPath);
      if (
        canonicalComparison === repoPathComparison ||
        otherWorkspacePaths.has(canonicalComparison) ||
        otherWorkspaceClaims.has(canonicalComparison) ||
        overlapsOtherWorkspace(canonicalPath)
      ) {
        continue;
      }
      if (seen.has(canonicalComparison)) {
        continue;
      }
      if (!inventoryPaths.has(canonicalComparison)) {
        return yield* Effect.fail(
          new HostValidationError({
            message: `Cannot establish that ${canonicalPath} is a registered worktree of ${repoPath}. Remove it manually, or retry without removing task worktrees.`,
            field: "worktreePath",
            details: { repoPath, taskId: candidate.taskId, worktreePath: canonicalPath },
          }),
        );
      }
      seen.add(canonicalComparison);
      worktreePaths.push(canonicalPath);
    }

    // A worktree under our base with no task or session evidence cannot be
    // attributed. Stop instead of guessing ownership or skipping it.
    const unclassifiedPaths: string[] = [];
    for (const worktree of inventory) {
      const normalized = normalizePathForComparison(worktree.worktreePath);
      if (seen.has(normalized)) {
        continue;
      }
      if (
        !pathStartsWith(worktree.worktreePath, managedWorktreeBasePath) &&
        !previousPrefixTaskPaths.has(normalized)
      ) {
        continue;
      }
      if (
        normalized === repoPathComparison ||
        otherWorkspacePaths.has(normalized) ||
        overlapsOtherWorkspace(worktree.worktreePath)
      ) {
        continue;
      }
      if (otherWorkspaceClaims.has(normalized)) {
        continue;
      }
      if (!(yield* dependencies.filesystem.exists(worktree.worktreePath))) {
        continue;
      }
      unclassifiedPaths.push(worktree.worktreePath);
    }
    if (unclassifiedPaths.length > 0) {
      return yield* Effect.fail(
        new HostValidationError({
          message: `Cannot classify registered worktree(s) for ${repoPath}: ${unclassifiedPaths.join(
            ", ",
          )}. Remove them manually, or retry without removing task worktrees.`,
          field: "worktreePath",
          details: { repoPath, unclassifiedPaths },
        }),
      );
    }

    return worktreePaths;
  });

const collectWorkspaceClaims = (
  dependencies: WorkspaceWorktreeInventoryDependencies,
  workspaceId: string,
  workspaces: WorkspaceRecord[],
) =>
  Effect.gen(function* () {
    const claims = new Set<string>();
    const tasks = yield* dependencies.taskOwnership.listTaskDirectoriesForWorktreeOwnership({
      runnerId: (yield* CurrentRunner)?.authority.runnerId,
      workspaces,
    });
    // These workspaces share the worktree base, so each task worktree is in it.
    const { taskWorktrees } = yield* readTaskWorktrees(dependencies, workspaceId, tasks);
    for (const { worktreePath } of taskWorktrees)
      claims.add(normalizePathForComparison(worktreePath));
    for (const task of tasks)
      for (const directory of task.sessionDirectories)
        claims.add(normalizePathForComparison(directory));
    return claims;
  });
