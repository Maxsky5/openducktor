import { checkTaskPlacement } from "./task-placement";
import { selectedRunnerId, type RunnerRegistryPort } from "../../../ports/runner-registry-port";
import { createWorktreeTargetErrors } from "../../git/worktree-target-errors";
import { taskWorktreeSetupSettings, withNamingModel } from "../../workspaces/shared-setting-needs";
import {
  requireShared,
  type RepoSettingsWithModels,
} from "../../workspaces/shared-repo-settings-reads";
import { startupStep } from "../../agent-sessions/session-startup-progress";
import { existingCheckoutStepMeta } from "../../agent-sessions/worktree-setup-plan";
import { hasSessionInWorktree } from "./task-worktree-recovery";
import type { AgentSessionRecord, RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import { Effect, Result } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import { requireCheckout } from "../../../domain/workspace-checkout";
import type { NamingService } from "../../naming/naming-service";
import { nameTaskBranch, taskBranchNamingStep } from "./task-branch-naming";
import {
  HostOperationError,
  HostValidationError,
  toHostOperationError,
} from "../../../effect/host-errors";
import type { RuntimeRegistryCallsPort } from "../../../ports/runtime-registry-port";
import type { TaskStorePort, TaskRecord } from "../../../ports/task-repository-ports";
import type { TaskWorkflowResolver } from "../../../ports/task-workflow-port";
import type { WorktreeStartPort } from "../../../ports/worktree-start-port";
import { taskWorktreeStartPointCandidates } from "../support/task-branches";
import type { RuntimeDefinitionsService } from "../../runtimes/runtime-definitions-service";
import type { WorkspaceSettingsService } from "../../workspaces/workspace-settings-service";
import { validateTaskSessionWorkflowAvailable } from "../support/task-session-workflow-validation";
import { requireNoUnpublishedDirectMerge } from "../support/direct-merge-block";
import { requireTaskEvent, requireWorkflowRole } from "../support/task-workflow-events";
import { resolveRuntimeDescriptorForTaskSession } from "../support/task-worktree-cleanup";
import { failOperationAfterRollback } from "../support/start-rollback-failure";
import {
  planNewTaskWorktree,
  prepareNewTaskWorktree,
  type PreparedTaskWorktree,
} from "../support/task-worktree-start";
import type { TaskServiceError } from "../task-service";
import type { TaskSessionLifecycleCoordinator } from "./task-session-lifecycle-coordinator";

export type PreparedTaskSessionStart = {
  workspaceId: string;
  rollback: PreparedTaskWorktree["rollback"];
  preparedStatus: string;
  role: string;
  runtimeKind: RuntimeKind;
  task: TaskRecord;
  workingDirectory: string;
};

export type TaskSessionStartPreparationInput = {
  workspaceId: string;
  taskId: string;
  role: string;
  runtimeKind: string;
  runtimeProfileId?: RuntimeProfileId;
  targetWorkingDirectory?: string;
  /** The settings that a launch read. Without them, the preparation reads them. */
  repoSettings?: RepoSettingsWithModels;
};

export type TaskSessionStartPreparationService = ReturnType<
  typeof createTaskSessionStartPreparationService
>;

export type TaskSessionStartPreparationDependencies = {
  taskStore: TaskStorePort;
  placement: Pick<import("./task-placement").TaskPlacementCoordinator, "prepare">;
  taskWorkflows: TaskWorkflowResolver;
  workspaceSettingsService: WorkspaceSettingsService;
  runtimeDefinitionsService: RuntimeDefinitionsService;
  runtimeRegistry: RuntimeRegistryCallsPort;
  /** The coarse steps of a new task worktree, which run on the runner. */
  worktreeStart: WorktreeStartPort;
  taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator;
  /** Names the branch of a new task worktree when the workspace has a naming model. */
  naming: NamingService;
  /** Resolves the runner display name for target fetch and branch errors. */
  runners?: Pick<RunnerRegistryPort, "list"> | undefined;
};

export const createTaskSessionStartPreparationService = ({
  taskStore,
  placement,
  taskWorkflows,
  workspaceSettingsService,
  runtimeDefinitionsService,
  runtimeRegistry,
  worktreeStart,
  taskSessionLifecycleCoordinator,
  naming,
  runners,
}: TaskSessionStartPreparationDependencies) => {
  const recoveryReason = (
    workspaceId: string,
    task: TaskRecord,
    worktreePath: string,
    sessions?: readonly AgentSessionRecord[],
  ) =>
    Effect.gen(function* () {
      if (!task.runnerId) return null;
      const used = yield* hasSessionInWorktree(
        taskStore,
        { workspaceId, taskId: task.id },
        worktreePath,
        sessions,
      );
      return used
        ? `The worktree of task ${task.id} is missing. Open a session of the task, select Restore, then start the action again.`
        : null;
    });

  /** The settings of a new task worktree. A reused worktree needs no shared setting. */
  const requireNewWorktreeSettings = (repoSettings: RepoSettingsWithModels, task: TaskRecord) =>
    requireShared(repoSettings, taskWorktreeSetupSettings(task)).pipe(
      Effect.map((config) => withNamingModel(repoSettings, config)),
    );

  return {
    /**
     * Checks a fresh start before the launch changes the task, with the rules of `prepare`: its
     * target directory, and the settings of a new worktree when the task worktree does not exist.
     */
    validateFreshStart(input: {
      workspaceId: string;
      task: TaskRecord;
      sessions: readonly AgentSessionRecord[] | undefined;
      role: string;
      targetWorkingDirectory: string | null;
      repoSettings: RepoSettingsWithModels;
    }): Effect.Effect<string | null, TaskServiceError> {
      return Effect.gen(function* () {
        // The runner resolves the task worktree. A target directory must be that worktree.
        const { workspaceId, task, sessions, role, targetWorkingDirectory, repoSettings } = input;
        const target = yield* worktreeStart.resolveTaskTarget({
          workspaceId,
          taskId: task.id,
          role,
          targetWorkingDirectory,
        });
        if (target.worktreeExists) return null;
        const reason = yield* recoveryReason(workspaceId, task, target.worktreePath, sessions);
        if (reason) return reason;
        yield* requireNewWorktreeSettings(repoSettings, task);
        return null;
      });
    },
    prepare(
      input: TaskSessionStartPreparationInput,
    ): Effect.Effect<PreparedTaskSessionStart, TaskServiceError> {
      return Effect.gen(function* () {
        const { runtimeKind, taskId, role } = input;
        // The caller holds the task lifecycle, so the task stays the same during the preparation.
        const task = yield* taskStore.getTask({ workspaceId: input.workspaceId, taskId });
        const selectedId = yield* selectedRunnerId;
        yield* checkTaskPlacement(task, selectedId);
        const workflow = taskWorkflows.forTask(task);
        const descriptor = yield* resolveRuntimeDescriptorForTaskSession(
          runtimeDefinitionsService,
          runtimeKind,
          yield* requireWorkflowRole(workflow, role),
        );
        // Fail before worktree setup when the shared runtime of this profile cannot accept work.
        yield* runtimeRegistry.requireReady(input.runtimeProfileId ?? descriptor.kind);
        // A reused worktree needs no shared setting. Only a new worktree needs its setup settings.
        const repoSettings =
          input.repoSettings ??
          (yield* workspaceSettingsService.readRepoSettings({
            workspaceId: input.workspaceId,
          }));
        const repoConfig = repoSettings.local;
        const { repoPath } = yield* requireCheckout(repoConfig);
        // The runner resolves the task worktree. The inspection checks a target directory after
        // the repository read, under the worktree lifecycle.
        const worktreePath = yield* worktreeStart.resolveTaskWorktree({
          workspaceId: input.workspaceId,
          taskId,
        });
        // The start point references that a new worktree checks, so the runner reads them with the
        // inspection. A failed plan fails later, at the step that needs it.
        const startPointPlan = yield* Effect.result(
          requireNewWorktreeSettings(repoSettings, task).pipe(
            Effect.flatMap((setupConfig) =>
              taskWorktreeStartPointCandidates(setupConfig, { repoPath, task }),
            ),
          ),
        );
        const references = Result.isSuccess(startPointPlan)
          ? startPointPlan.success.candidates.map(({ reference }) => reference)
          : [];
        const fetchRemote = Result.isSuccess(startPointPlan) ? startPointPlan.success.remote : null;

        let rollback: PreparedTaskWorktree["rollback"] = () => Effect.void;
        const prepared = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* taskSessionLifecycleCoordinator.acquireWorktreeLifecycle([worktreePath]);
            // The runner reads the repository and the task worktree in one operation.
            const inspection = yield* worktreeStart.inspectTask({
              repoPath,
              workspaceId: input.workspaceId,
              taskId,
              role,
              targetWorkingDirectory: input.targetWorkingDirectory || null,
              references,
              fetchRemote,
            });
            const { canonicalRepoPath } = inspection;
            if (inspection.worktree === null) {
              return yield* Effect.fail(
                new HostValidationError({
                  field: "repoPath",
                  message: `Not a git repository: ${canonicalRepoPath}`,
                  details: { repoPath: canonicalRepoPath, taskId, role },
                }),
              );
            }
            const worktreeRead = inspection.worktree;
            return yield* Effect.result(
              Effect.gen(function* () {
                yield* validateTaskSessionWorkflowAvailable(
                  workflow,
                  task,
                  role,
                  input.workspaceId,
                );
                const startEvent = workflow.roleStartEvent(role);
                if (startEvent !== undefined) {
                  yield* requireTaskEvent(workflow, startEvent, task);
                  yield* requireNoUnpublishedDirectMerge(
                    taskStore,
                    { workspaceId: input.workspaceId, taskId },
                    task.status,
                  );
                }
                const worktree = yield* Effect.fromResult(worktreeRead);
                const target = { workspaceId: input.workspaceId, taskId, runnerId: selectedId };
                if (worktree.exists) {
                  const isMainCheckout =
                    normalizePathForComparison(worktreePath) ===
                    normalizePathForComparison(canonicalRepoPath);
                  yield* startupStep(
                    existingCheckoutStepMeta(worktreePath, isMainCheckout, "Reuse task worktree"),
                    Effect.fromResult(worktree.checkout).pipe(
                      Effect.flatMap(() => placement.prepare(target, Effect.void)),
                    ),
                  );
                } else {
                  const reason = yield* recoveryReason(input.workspaceId, task, worktreePath);
                  if (reason)
                    return yield* new HostValidationError({ field: "taskId", message: reason });
                  const setupConfig = yield* requireNewWorktreeSettings(repoSettings, task);
                  const plan = yield* Effect.fromResult(startPointPlan);
                  const targetErrors = createWorktreeTargetErrors({
                    runners,
                    runnerId: selectedId,
                    repoPath: canonicalRepoPath,
                    workspaceName: repoConfig.workspaceName,
                    target: plan.configuredTargetBranch,
                    remote: plan.remote,
                  });
                  if (worktree.fetch && Result.isFailure(worktree.fetch)) {
                    return yield* targetErrors.failFetch(worktree.fetch.failure);
                  }
                  const startPoint = yield* planNewTaskWorktree(
                    plan,
                    worktree.references,
                    setupConfig,
                    canonicalRepoPath,
                    worktreePath,
                    taskBranchNamingStep(setupConfig),
                    targetErrors,
                  );
                  const branch = yield* nameTaskBranch(
                    { naming, branchRefs: Effect.fromResult(worktree.branchRefs) },
                    { repoConfig: setupConfig, task },
                  );
                  const placed = yield* placement.prepare(
                    target,
                    prepareNewTaskWorktree(
                      { worktreeStart },
                      setupConfig,
                      task,
                      canonicalRepoPath,
                      worktreePath,
                      branch,
                      startPoint,
                    ),
                  );
                  rollback = () =>
                    Effect.scoped(
                      taskSessionLifecycleCoordinator
                        .acquireWorktreeLifecycle([worktreePath])
                        .pipe(
                          Effect.andThen(placed.value.rollback()),
                          Effect.andThen(
                            placed.release.pipe(
                              Effect.mapError((cause) =>
                                toHostOperationError(cause, "task.release-runner"),
                              ),
                            ),
                          ),
                        ),
                    );
                }
                return {
                  workspaceId: input.workspaceId,
                  rollback,
                  preparedStatus: task.status,
                  role,
                  runtimeKind: descriptor.kind,
                  task,
                  workingDirectory: worktreePath,
                } satisfies PreparedTaskSessionStart;
              }).pipe(Effect.onInterrupt(() => rollback().pipe(Effect.orDie))),
            );
          }),
        );
        if (prepared._tag === "Success") {
          return prepared.success;
        }
        return yield* failOperationAfterRollback(rollback(), prepared.failure, {
          operation: "task.session_start.prepare",
          details: { workspaceId: input.workspaceId, taskId, role, worktreePath },
        });
      });
    },
    complete(
      prepared: Pick<PreparedTaskSessionStart, "workspaceId" | "task" | "role" | "preparedStatus">,
      /** Commits the start event inside the task mutation that publishes it. */
      applyStartEvent: (input: {
        workspaceId: string;
        taskId: string;
        eventId: string;
      }) => Effect.Effect<unknown, TaskServiceError>,
    ) {
      return Effect.gen(function* () {
        const task = yield* taskStore.getTask({
          workspaceId: prepared.workspaceId,
          taskId: prepared.task.id,
        });
        const selectedId = yield* selectedRunnerId;
        yield* checkTaskPlacement(task, selectedId);
        const workflow = taskWorkflows.forTask(task);
        const startEvent = workflow.roleStartEvent(prepared.role);
        if (startEvent === undefined) {
          yield* validateTaskSessionWorkflowAvailable(
            workflow,
            task,
            prepared.role,
            prepared.workspaceId,
          );
          return;
        }
        if (task.status !== prepared.preparedStatus) {
          return yield* Effect.fail(
            new HostOperationError({
              operation: "task.session_start.complete",
              message: `Task ${task.id} changed from ${prepared.preparedStatus} to ${task.status} while ${workflow.role(prepared.role).label} startup was in progress.`,
              details: { workspaceId: prepared.workspaceId, taskId: task.id },
            }),
          );
        }
        const decision = yield* requireTaskEvent(workflow, startEvent, task);
        if (decision.kind === "transition") {
          yield* applyStartEvent({
            workspaceId: prepared.workspaceId,
            taskId: task.id,
            eventId: startEvent,
          });
        }
      });
    },
  };
};
