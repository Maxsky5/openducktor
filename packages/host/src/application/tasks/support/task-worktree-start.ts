import type { RepoConfig } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import { classifyWorkspaceCheckout } from "../../git/workspace-checkout";
import { planWorktreeSetup } from "../../agent-sessions/worktree-setup-plan";
import type { requireBuildStartDependencies } from "./required-task-dependencies";
import {
  pickStartPoint,
  type TaskTargetSettings,
  type TaskWorktreeStartPoint,
  type TaskWorktreeStartPointPlan,
} from "./task-branches";
import { failOperationAfterRollback } from "./start-rollback-failure";
import type { HostError } from "../../../effect/host-errors";
import type { TaskRecord, TaskStorePort } from "../../../ports/task-repository-ports";
import type { ReferenceRead, WorktreeStartPort } from "../../../ports/worktree-start-port";

type BuildStartDependencies = ReturnType<typeof requireBuildStartDependencies>;
/** The settings of a new task worktree, which `taskWorktreeSetupSettings` requires. */
type TaskWorktreeSetupConfig = TaskTargetSettings &
  Pick<RepoConfig, "workspaceId" | "worktreeCopyPaths" | "actions">;

export type PreparedTaskWorktree = {
  rollback: () => Effect.Effect<void, HostError>;
  worktreePath: string;
};

export const validateExistingGitTaskWorktree = (
  dependencies: Pick<BuildStartDependencies, "gitPort">,
  canonicalRepoPath: string,
  worktreePath: string,
  taskId: string,
) =>
  Effect.gen(function* () {
    const [canonicalWorktreePath, canonicalRepositoryPath] = yield* Effect.all([
      dependencies.gitPort.canonicalizePath(worktreePath),
      dependencies.gitPort.canonicalizePath(canonicalRepoPath),
    ]);
    const checkout = yield* classifyWorkspaceCheckout(dependencies.gitPort, {
      canonicalRepoPath: canonicalRepositoryPath,
      canonicalDirectory: canonicalWorktreePath,
    });
    if (checkout === "local_worktree") return;
    const message = {
      local_repo_root: `Canonical worktree for task ${taskId} resolves to the repository root.`,
      not_git_directory: `Canonical task worktree path exists but is not a Git worktree: ${worktreePath}`,
      outside_workspace: `Existing canonical path is not a registered worktree for task ${taskId}: ${worktreePath}`,
    }[checkout];
    return yield* Effect.fail(
      new HostValidationError({
        field: "taskId",
        message,
        details: { repoPath: canonicalRepoPath, taskId, worktreePath },
      }),
    );
  });

/**
 * Publishes every setup step of a new task worktree, with the naming step first, before the
 * naming model writes the branch. Returns the start point of the worktree.
 */
export const planNewTaskWorktree = (
  startPoints: TaskWorktreeStartPointPlan,
  /** The reads of the start point references, which the runner made with the inspection. */
  references: readonly ReferenceRead[],
  repoConfig: TaskWorktreeSetupConfig,
  canonicalRepoPath: string,
  worktreePath: string,
  namingStep: { id: string; label: string } | null,
) =>
  Effect.gen(function* () {
    const startPoint = yield* pickStartPoint(startPoints, references, canonicalRepoPath);
    yield* planWorktreeSetup({
      label: "Create task worktree",
      worktreePath,
      branch: null,
      namingStep,
      upstreamRemote: startPoint.upstreamRemote,
      repoConfig,
    });
    return startPoint;
  });

/**
 * Prepares a new task worktree on the runner in one operation, then gives the task the runner. The
 * runner rolls back its own failure. An interruption cancels the operation, which also rolls back.
 * After a later failure, the caller rolls the worktree back with `rollback`.
 */
export const prepareNewTaskWorktree = (
  dependencies: {
    taskStore: Pick<TaskStorePort, "assignTaskRunner">;
    worktreeStart: Pick<WorktreeStartPort, "prepareTask" | "rollbackTask">;
    /** The embedded runner, which the task gets with its first worktree. */
    runnerId: string;
  },
  repoConfig: TaskWorktreeSetupConfig,
  task: TaskRecord,
  canonicalRepoPath: string,
  /** The task worktree, as the runner resolved it. */
  worktreePath: string,
  /** A free branch, as `nameTaskBranch` chose it. An existing remote branch of it is a collision. */
  branch: string,
  /** The start point that `planNewTaskWorktree` resolved. */
  startPoint: TaskWorktreeStartPoint,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { workspaceId } = repoConfig;
      const prepared = yield* restore(
        dependencies.worktreeStart.prepareTask({
          workspaceId,
          taskId: task.id,
          repoPath: canonicalRepoPath,
          branch,
          startPoint: startPoint.reference,
          upstreamRemote: startPoint.upstreamRemote,
          copyPaths: repoConfig.worktreeCopyPaths,
          actions: repoConfig.actions,
        }),
      );
      const rollback = () =>
        dependencies.worktreeStart.rollbackTask({
          workspaceId,
          taskId: task.id,
          repoPath: canonicalRepoPath,
          branch,
          ...prepared,
        });
      // The task runs on the runner of its first worktree.
      const assigned = yield* Effect.result(
        dependencies.taskStore.assignTaskRunner({
          workspaceId,
          taskId: task.id,
          runnerId: dependencies.runnerId,
        }),
      );
      if (assigned._tag === "Failure") {
        return yield* failOperationAfterRollback(rollback(), assigned.failure, {
          operation: "task.build_start.prepare_worktree",
          details: { repoPath: canonicalRepoPath, taskId: task.id, worktreePath },
        });
      }
      return { rollback, worktreePath } satisfies PreparedTaskWorktree;
    }),
  );
