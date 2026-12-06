import { taskWorktreeSetupSettings } from "../../workspaces/shared-setting-needs";
import { requireShared, type RepoSettingsRead } from "../../workspaces/shared-repo-settings-reads";
import { resolveTaskSessionStartTarget } from "./task-session-start-target";
import { startupStep } from "../../agent-sessions/session-startup-progress";
import { existingCheckoutStepMeta } from "../../agent-sessions/worktree-setup-plan";
import type { RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../../domain/path-comparison";
import type { NamingService } from "../../naming/naming-service";
import { nameTaskBranch, taskBranchNamingStep } from "./task-branch-naming";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import type { GitPort } from "../../../ports/git-port";
import type { RuntimeRegistryPort } from "../../../ports/runtime-registry-port";
import type { SettingsConfigPort } from "../../../ports/settings-config-port";
import type { TaskStorePort, TaskRecord } from "../../../ports/task-repository-ports";
import type { TaskWorkflowResolver } from "../../../ports/task-workflow-port";
import type { WorktreeFilePort } from "../../../ports/worktree-file-port";
import type { WorktreeActionRunner } from "../../actions/worktree-action-runner";
import type { RuntimeDefinitionsService } from "../../runtimes/runtime-definitions-service";
import type { WorkspaceSettingsService } from "../../workspaces/workspace-settings-service";
import {
  requireBuildStartDependencies,
  requireDependencies,
} from "../support/required-task-dependencies";
import { validateTaskSessionWorkflowAvailable } from "../support/task-session-workflow-validation";
import { requireNoUnpublishedDirectMerge } from "../support/direct-merge-block";
import { requireTaskEvent, requireWorkflowRole } from "../support/task-workflow-events";
import { resolveRuntimeDescriptorForTaskSession } from "../support/task-worktree-cleanup";
import { failOperationAfterRollback } from "../support/task-worktree-rollback";
import {
  planNewTaskWorktree,
  prepareNewTaskWorktree,
  type PreparedTaskWorktree,
  validateExistingGitTaskWorktree,
} from "../support/task-worktree-start";
import type { TaskServiceError } from "../task-service";
import type { TaskSessionLifecycleCoordinator } from "./task-session-lifecycle-coordinator";

export type PreparedTaskSessionStart = {
  workspaceId: string;
  canonicalRepoPath: string;
  rollback: PreparedTaskWorktree["rollback"];
  preparedStatus: string;
  role: string;
  runtimeKind: RuntimeKind;
  task: TaskRecord;
  workingDirectory: string;
};

export type TaskSessionStartPreparationInput = {
  workspaceId: string;
  canonicalRepoPath: string;
  taskId: string;
  role: string;
  runtimeKind: string;
  runtimeProfileId?: RuntimeProfileId;
  targetWorkingDirectory?: string;
  /** The settings that a launch read. Without them, the preparation reads them. */
  repoSettings?: RepoSettingsRead;
};

export type TaskSessionStartPreparationService = ReturnType<
  typeof createTaskSessionStartPreparationService
>;

export type TaskSessionStartPreparationDependencies = {
  gitPort?: GitPort;
  taskStore: TaskStorePort;
  taskWorkflows: TaskWorkflowResolver;
  settingsConfig?: SettingsConfigPort;
  worktreeActions?: WorktreeActionRunner;
  workspaceSettingsService?: WorkspaceSettingsService;
  runtimeDefinitionsService?: RuntimeDefinitionsService;
  runtimeRegistry?: RuntimeRegistryPort;
  worktreeFiles?: WorktreeFilePort;
  taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator;
  /** Names the branch of a new task worktree when the workspace has a naming model. */
  naming: NamingService;
};

export const createTaskSessionStartPreparationService = ({
  gitPort,
  taskStore,
  taskWorkflows,
  settingsConfig,
  worktreeActions,
  workspaceSettingsService,
  runtimeDefinitionsService,
  runtimeRegistry,
  worktreeFiles,
  taskSessionLifecycleCoordinator,
  naming,
}: TaskSessionStartPreparationDependencies) => {
  const requireStartDependencies = () =>
    requireDependencies(() =>
      requireBuildStartDependencies(
        gitPort,
        runtimeDefinitionsService,
        runtimeRegistry,
        settingsConfig,
        worktreeActions,
        worktreeFiles,
        workspaceSettingsService,
      ),
    );
  type StartDependencies = Effect.Success<ReturnType<typeof requireStartDependencies>>;

  /** The task worktree of a fresh start. A target directory must be that worktree. */
  const resolveTaskWorktree = (
    dependencies: StartDependencies,
    repoConfig: RepoSettingsRead["local"],
    input: TaskSessionStartPreparationInput,
  ) => {
    const targetInput: Parameters<typeof resolveTaskSessionStartTarget>[0] = {
      settingsConfig: dependencies.settingsConfig,
      gitPort: dependencies.gitPort,
      repoConfig,
      taskId: input.taskId,
      role: input.role,
    };
    if (input.targetWorkingDirectory)
      targetInput.targetWorkingDirectory = input.targetWorkingDirectory;
    return resolveTaskSessionStartTarget(targetInput);
  };

  /** The settings of a new task worktree. A reused worktree needs no shared setting. */
  const requireNewWorktreeSettings = (repoSettings: RepoSettingsRead, task: TaskRecord) =>
    requireShared(repoSettings, taskWorktreeSetupSettings(task));

  return {
    /**
     * Checks a fresh start before the launch changes the task, with the rules of `prepare`: its
     * target directory, and the settings of a new worktree when the task worktree does not exist.
     */
    validateFreshStart(
      input: TaskSessionStartPreparationInput & { repoSettings: RepoSettingsRead },
    ): Effect.Effect<void, TaskServiceError> {
      return Effect.gen(function* () {
        const dependencies = yield* requireStartDependencies();
        const target = yield* resolveTaskWorktree(dependencies, input.repoSettings.local, input);
        const exists =
          target.worktreeExists ??
          (yield* dependencies.settingsConfig.pathExists(target.worktreePath));
        if (exists) return;
        const task = yield* taskStore.getTask({
          workspaceId: input.workspaceId,
          repoPath: input.canonicalRepoPath,
          taskId: input.taskId,
        });
        yield* requireNewWorktreeSettings(input.repoSettings, task);
      });
    },
    prepare(
      input: TaskSessionStartPreparationInput,
    ): Effect.Effect<PreparedTaskSessionStart, TaskServiceError> {
      return Effect.gen(function* () {
        const { canonicalRepoPath: canonicalInputRepoPath, runtimeKind, taskId, role } = input;
        const dependencies = yield* requireStartDependencies();
        // The caller holds the task lifecycle, so the task stays the same during the preparation.
        const task = yield* taskStore.getTask({
          workspaceId: input.workspaceId,
          repoPath: canonicalInputRepoPath,
          taskId,
        });
        const workflow = taskWorkflows.forTask(task);
        const descriptor = yield* resolveRuntimeDescriptorForTaskSession(
          dependencies.runtimeDefinitionsService,
          runtimeKind,
          yield* requireWorkflowRole(workflow, role),
        );
        // Fail before worktree setup when the shared runtime of this profile cannot accept work.
        yield* dependencies.runtimeRegistry.requireReady(input.runtimeProfileId ?? descriptor.kind);
        // A reused worktree needs no shared setting. Only a new worktree needs its setup settings.
        const repoSettings =
          input.repoSettings ??
          (yield* dependencies.workspaceSettingsService.readRepoSettings({
            workspaceId: input.workspaceId,
            repoPath: input.canonicalRepoPath,
          }));
        const repoConfig = repoSettings.local;
        const canonicalRepoPath = yield* dependencies.gitPort.canonicalizePath(repoConfig.repoPath);
        if (
          normalizePathForComparison(canonicalRepoPath) !==
          normalizePathForComparison(canonicalInputRepoPath)
        ) {
          return yield* Effect.fail(
            new HostValidationError({
              field: "repoPath",
              message: `Repository config resolved to a different repository: ${canonicalRepoPath}`,
              details: { repoPath: canonicalInputRepoPath, configuredRepoPath: canonicalRepoPath },
            }),
          );
        }
        if (!(yield* dependencies.gitPort.isGitRepository(canonicalRepoPath))) {
          return yield* Effect.fail(
            new HostValidationError({
              field: "repoPath",
              message: `Not a git repository: ${canonicalRepoPath}`,
              details: { repoPath: canonicalRepoPath, taskId, role },
            }),
          );
        }
        const { worktreeBase, worktreePath } = yield* resolveTaskWorktree(
          dependencies,
          repoConfig,
          input,
        );

        let rollback: PreparedTaskWorktree["rollback"] = () => Effect.void;
        const prepared = yield* Effect.result(
          Effect.gen(function* () {
            yield* validateTaskSessionWorkflowAvailable(workflow, task, role, canonicalRepoPath);
            const startEvent = workflow.roleStartEvent(role);
            if (startEvent !== undefined) {
              yield* requireTaskEvent(workflow, startEvent, task);
              yield* requireNoUnpublishedDirectMerge(
                taskStore,
                { workspaceId: input.workspaceId, repoPath: canonicalInputRepoPath, taskId },
                task.status,
              );
            }
            yield* Effect.scoped(
              Effect.gen(function* () {
                yield* taskSessionLifecycleCoordinator.acquireWorktreeLifecycle([worktreePath]);
                const exists = yield* dependencies.settingsConfig.pathExists(worktreePath);
                if (exists) {
                  const isMainCheckout =
                    normalizePathForComparison(worktreePath) ===
                    normalizePathForComparison(canonicalRepoPath);
                  yield* startupStep(
                    existingCheckoutStepMeta(worktreePath, isMainCheckout, "Reuse task worktree"),
                    validateExistingGitTaskWorktree(
                      dependencies,
                      canonicalRepoPath,
                      worktreePath,
                      taskId,
                    ),
                  );
                } else {
                  const setupConfig = yield* requireNewWorktreeSettings(repoSettings, task);
                  const startPoint = yield* planNewTaskWorktree(
                    dependencies,
                    setupConfig,
                    task,
                    canonicalRepoPath,
                    worktreePath,
                    taskBranchNamingStep(setupConfig),
                  );
                  const branch = yield* nameTaskBranch(
                    { naming, git: dependencies.gitPort },
                    { repoConfig: setupConfig, repoPath: canonicalRepoPath, task },
                  );
                  const newWorktree = yield* prepareNewTaskWorktree(
                    { ...dependencies, taskStore },
                    setupConfig,
                    task,
                    canonicalRepoPath,
                    worktreeBase,
                    worktreePath,
                    branch,
                    startPoint,
                  );
                  rollback = () =>
                    Effect.scoped(
                      taskSessionLifecycleCoordinator
                        .acquireWorktreeLifecycle([worktreePath])
                        .pipe(Effect.andThen(newWorktree.rollback())),
                    );
                }
              }),
            );
            return {
              workspaceId: input.workspaceId,
              canonicalRepoPath,
              rollback,
              preparedStatus: task.status,
              role,
              runtimeKind: descriptor.kind,
              task,
              workingDirectory: worktreePath,
            } satisfies PreparedTaskSessionStart;
          }).pipe(Effect.onInterrupt(() => rollback().pipe(Effect.orDie))),
        );
        if (prepared._tag === "Success") {
          return prepared.success;
        }
        return yield* failOperationAfterRollback(rollback(), prepared.failure, {
          operation: "task.session_start.prepare",
          details: { repoPath: canonicalRepoPath, taskId, role, worktreePath },
        });
      });
    },
    complete(
      prepared: PreparedTaskSessionStart,
      /** Commits the start event inside the task mutation that publishes it. */
      applyStartEvent: (input: {
        workspaceId: string;
        repoPath: string;
        taskId: string;
        eventId: string;
      }) => Effect.Effect<unknown, TaskServiceError>,
    ) {
      return Effect.gen(function* () {
        const task = yield* taskStore.getTask({
          workspaceId: prepared.workspaceId,
          repoPath: prepared.canonicalRepoPath,
          taskId: prepared.task.id,
        });
        const workflow = taskWorkflows.forTask(task);
        const startEvent = workflow.roleStartEvent(prepared.role);
        if (startEvent === undefined) {
          yield* validateTaskSessionWorkflowAvailable(
            workflow,
            task,
            prepared.role,
            prepared.canonicalRepoPath,
          );
          return;
        }
        if (task.status !== prepared.preparedStatus) {
          return yield* Effect.fail(
            new HostOperationError({
              operation: "task.session_start.complete",
              message: `Task ${task.id} changed from ${prepared.preparedStatus} to ${task.status} while ${workflow.role(prepared.role).label} startup was in progress.`,
              details: { repoPath: prepared.canonicalRepoPath, taskId: task.id },
            }),
          );
        }
        const decision = yield* requireTaskEvent(workflow, startEvent, task);
        if (decision.kind === "transition") {
          yield* applyStartEvent({
            workspaceId: prepared.workspaceId,
            repoPath: prepared.canonicalRepoPath,
            taskId: task.id,
            eventId: startEvent,
          });
        }
      });
    },
  };
};
