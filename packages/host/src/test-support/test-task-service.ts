import { testSyncTargets } from "./task-sync-targets";
import {
  type CreateTaskServiceInput as ProductionTaskServiceInput,
  createTaskServiceWithMutationProgress as createProductionTaskServiceWithMutationProgress,
  type TaskService,
  type TaskServiceError,
  type TaskServiceWithMutationProgress,
} from "../application/tasks/task-service";
import type { TaskMutationProgressFailure } from "../application/tasks/task-mutation-progress-failure";
import { Effect } from "effect";
import type { FilesystemPort } from "../ports/filesystem-port";
import type { MachineGitPort } from "../ports/git-port";
import type { MachinePathsPort } from "../ports/machine-paths-port";
import type { SystemCommandPort } from "../ports/system-command-port";
import type { RunnerTaskBranchClaimsPort } from "../ports/task-branch-claims-port";
import type { RunnerWorkspaceCheckoutsPort } from "../ports/workspace-checkouts-port";
import type { MachineWorktreeFilePort } from "../ports/worktree-file-port";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../application/tasks/worktrees/task-session-lifecycle-coordinator";
import { createRunnerLocalToolsTestDouble } from "./runner-machine-test-ports";
import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "./runner-store-test-doubles";
import {
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createSettingsConfigTestDouble,
  createWorkspaceSettingsServiceTestDouble,
  createWorktreeFilePortTestDouble,
  noTaskSessionsGuard,
  unexpectedEffectCall,
} from "./service-test-doubles";
import { testWorkspaceWorkflows } from "./task-workflows";
import { createTaskBranchClaimsTestDouble } from "./task-store-test-double";
import { createTestRunnerPorts } from "./test-runner-ports";
import { createMachinePathsTestDouble } from "./worktree-bases";

/**
 * The input of a test task service. The runner steps that a test does not give run on a test
 * runner core over the runner link, with the machine ports of the test. A missing machine or server
 * port fails each call.
 */
export type CreateTaskServiceInput = Partial<
  Omit<ProductionTaskServiceInput, "taskBranchClaims" | "gitPort" | "filesystem">
> &
  Pick<ProductionTaskServiceInput, "taskStore" | "taskWorkflows"> & {
    /** The branch claims store of the test runner. The server reaches it over the runner link. */
    runnerBranchClaims?: RunnerTaskBranchClaimsPort;
    /** The Git port of the test machine. The server and the runner use it. */
    gitPort?: MachineGitPort;
    /** The path checks of the test machine. The server and the runner use them. */
    filesystem?: FilesystemPort;
    worktreeFiles?: MachineWorktreeFilePort;
    /** The system commands of the runner, which run the worktree hooks. */
    systemCommands?: SystemCommandPort;
    /** The checkout records of the test runner. Without them, the runner has no checkout. */
    runnerCheckouts?: Partial<RunnerWorkspaceCheckoutsPort>;
    /** The paths of the test runner. */
    paths?: Partial<MachinePathsPort>;
  };

/** Fills the runner steps and the ports that a test does not give. */
export const withRunnerSteps = ({
  paths,
  systemCommands,
  runnerCheckouts,
  runnerBranchClaims = createTaskBranchClaimsTestDouble(),
  ...input
}: CreateTaskServiceInput): ProductionTaskServiceInput => {
  const gitPort = input.gitPort ?? createGitPortTestDouble({});
  const filesystem = input.filesystem ?? createFilesystemPortTestDouble({});
  const runner = createTestRunnerPorts({
    git: gitPort,
    filesystem,
    worktreeFiles: input.worktreeFiles ?? createWorktreeFilePortTestDouble({}),
    paths: createMachinePathsTestDouble(paths),
    store: createRunnerStoreTestPorts({
      checkouts: createWorkspaceCheckoutsTestDouble([], runnerCheckouts),
      taskBranchClaims: runnerBranchClaims,
    }),
    ...(systemCommands && { localTools: createRunnerLocalToolsTestDouble({ systemCommands }) }),
  });
  return {
    ...input,
    gitPort,
    filesystem,
    taskCleanup: input.taskCleanup ?? runner.taskCleanup,
    taskGit: input.taskGit ?? runner.taskGit,
    checkoutReads: input.checkoutReads ?? runner.checkoutReads,
    worktreeStart: input.worktreeStart ?? runner.worktreeStart,
    taskBranchClaims: runner.taskBranchClaims,
    syncTargets: input.syncTargets ?? testSyncTargets,
    onCheckout: () => (work) => work,
    reconcileForReset: () => Effect.die("Unexpected pending task in a single-runner test."),
    requireTaskNotMoving: input.requireTaskNotMoving ?? (() => Effect.void),
    isPlacementActive:
      input.isPlacementActive ?? unexpectedEffectCall("placement", "isPlacementActive"),
    terminalService: input.terminalService ?? {
      acquireTaskCleanup: unexpectedEffectCall("terminal service", "acquireTaskCleanup"),
    },
    gitProviderResolver: input.gitProviderResolver ?? {
      resolve: unexpectedEffectCall("Git provider resolver", "resolve"),
      resolveConfigured: unexpectedEffectCall("Git provider resolver", "resolveConfigured"),
    },
    workspaceWorkflows: input.workspaceWorkflows ?? testWorkspaceWorkflows(input.taskWorkflows),
    taskActivityGuard: input.taskActivityGuard ?? noTaskSessionsGuard,
    settingsConfig: input.settingsConfig ?? createSettingsConfigTestDouble({}),
    taskWorktreeService: input.taskWorktreeService ?? {
      getTaskWorktree: unexpectedEffectCall("task worktree service", "getTaskWorktree"),
    },
    workspaceSettingsService:
      input.workspaceSettingsService ?? createWorkspaceSettingsServiceTestDouble({}),
    taskMergeGit: input.taskMergeGit ?? {
      readWorkspace: unexpectedEffectCall("task merge Git", "readWorkspace"),
    },
    // The gates of this process. A test of the runner link passes the gates of the runner.
    taskSessionLifecycleCoordinator:
      input.taskSessionLifecycleCoordinator ??
      createTaskSessionLifecycleCoordinator(createWorktreeGates()),
  };
};

const discardTaskMutationProgress = <A>(
  effect: Effect.Effect<A, TaskServiceError | TaskMutationProgressFailure>,
): Effect.Effect<A, TaskServiceError> =>
  effect.pipe(
    Effect.catchTag("TaskMutationProgressFailure", (progressFailure) =>
      Effect.fail(progressFailure.failure),
    ),
  );

const withoutTaskMutationProgress = (
  taskService: TaskServiceWithMutationProgress,
): TaskService => ({
  ...taskService,
  createTask: (input) => discardTaskMutationProgress(taskService.createTask(input)),
  deleteTask: (input) => discardTaskMutationProgress(taskService.deleteTask(input)),
  directMerge: (input) => discardTaskMutationProgress(taskService.directMerge(input)),
  completeDirectMerge: (input) =>
    discardTaskMutationProgress(taskService.completeDirectMerge(input)),
  linkMergedPullRequest: (input) =>
    discardTaskMutationProgress(taskService.linkMergedPullRequest(input)),
  applyTaskEvent: (input) =>
    discardTaskMutationProgress(taskService.applyTaskEvent(input)).pipe(
      Effect.map(({ task }) => task),
    ),
  resetTask: (input) =>
    discardTaskMutationProgress(taskService.resetTask(input)).pipe(Effect.map(({ task }) => task)),
  workflowArtifactSave: (input) =>
    discardTaskMutationProgress(taskService.workflowArtifactSave(input)),
  updateTask: (input) => discardTaskMutationProgress(taskService.updateTask(input)),
});

/** The task service with the plain failure and result of each mutation. */
export const createTaskService = (input: CreateTaskServiceInput) =>
  withoutTaskMutationProgress(createTaskServiceWithMutationProgress(input));

export const createTaskServiceWithMutationProgress = (input: CreateTaskServiceInput) =>
  createProductionTaskServiceWithMutationProgress(withRunnerSteps(input));
