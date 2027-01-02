import type { RunnerLifecyclePort } from "../../../ports/runner-lifecycle-port";
import type { WorkspaceSettingsError } from "../../../application/workspaces/workspace-settings-service";
import type { NotificationService } from "../../../application/notifications/notification-service";
import type { AutopilotService } from "../../../application/autopilot/autopilot-service";
import { Effect } from "effect";
import type { TaskAssetStagingService } from "../../../application/task-assets/task-asset-staging-service";
import type {
  TaskSyncLoopHandle,
  TaskSyncService,
} from "../../../application/tasks/sync/task-sync-service";
import type { BranchAutoUpdateService } from "../../../application/git/branch-auto-update-service";
import type { RunnerGitRefreshService } from "../../../application/git/runner-git-refresh-service";
import type { TaskMergeDetectionService } from "../../../application/tasks/merge-detection/task-merge-detection-service";
import {
  type HostError,
  HostOperationError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import type { AzureDevOpsConnectionPort } from "../../../ports/azure-devops-connection-port";
import type { TaskStoreError } from "../../../ports/task-repository-ports";
import {
  type HostLifecycleLogger,
  type HostShutdownStep,
  runShutdownSteps,
  writeHostLifecycleLog,
} from "../../host-lifecycle";

export type NodeHostRouterLifecycle = {
  initialize: () => Effect.Effect<
    void,
    HostOperationErrorAggregate | TaskStoreError | WorkspaceSettingsError
  >;
  dispose: () => Effect.Effect<void, HostOperationErrorAggregate>;
};

export const createNodeHostRouterLifecycle = ({
  assets,
  initializeAdmission,
  initializeMessageQueues,
  shutdownWorkspaceImports,
  shutdownWorkspaceSessionPersistence,
  drainSessionFacts,
  shutdownSubagents,
  shutdownSessionLaunches,
  shutdownMessageDeliveries,
  unsubscribeImportCatalogs,
  notifications,
  sessionSnoozes,
  autopilot,
  routines,
  azureDevOpsConnection,
  workspaceProviderSetup,
  runner,
  lifecycleLogger,
  startupSweep,
  taskAssetStagingService,
  taskSyncService,
  mergeDetection,
  runnerGitRefresh,
  branchAutoUpdates,
}: {
  initializeMessageQueues: () => Effect.Effect<void, HostOperationErrorAggregate>;
  initializeAdmission: () => Effect.Effect<void, WorkspaceSettingsError>;
  shutdownWorkspaceImports: () => Effect.Effect<void, HostOperationErrorAggregate>;
  shutdownWorkspaceSessionPersistence: () => Effect.Effect<void>;
  /** Waits until the last session facts of the runner and the subagent links are saved. */
  drainSessionFacts: () => Effect.Effect<void, HostError>;
  shutdownSubagents: () => Effect.Effect<void>;
  shutdownSessionLaunches: () => Effect.Effect<void>;
  shutdownMessageDeliveries: () => Effect.Effect<void>;
  unsubscribeImportCatalogs: () => void;
  notifications: Pick<NotificationService, "initialize" | "dispose">;
  /** Deletes the past-due snoozes before the host serves commands, then watches the others. */
  sessionSnoozes: {
    initialize(): Effect.Effect<void, TaskStoreError | WorkspaceSettingsError>;
    dispose(): Effect.Effect<void>;
  };
  autopilot: Pick<AutopilotService, "initialize" | "dispose">;
  routines: { initialize(): Effect.Effect<void>; dispose(): Effect.Effect<void> };
  assets: { taskStoreConnectionShutdownStep: HostShutdownStep };
  azureDevOpsConnection: Pick<AzureDevOpsConnectionPort, "shutdown">;
  workspaceProviderSetup: {
    shutdown(): Effect.Effect<void, import("../../../effect/host-errors").HostError>;
  };
  /** The runner. It starts and stops its own parts in the phases that the server calls. */
  runner: RunnerLifecyclePort | null;
  lifecycleLogger: HostLifecycleLogger;
  startupSweep: () => Effect.Effect<void, TaskStoreError>;
  taskAssetStagingService: Pick<TaskAssetStagingService, "shutdownCleanup">;
  taskSyncService: Pick<TaskSyncService, "startTaskSyncLoop">;
  mergeDetection: Pick<TaskMergeDetectionService, "shutdown">;
  runnerGitRefresh: Pick<RunnerGitRefreshService, "start" | "shutdown">;
  branchAutoUpdates: Pick<BranchAutoUpdateService, "start" | "shutdown">;
}): NodeHostRouterLifecycle => {
  let taskSyncLoop: TaskSyncLoopHandle | null = null;
  const stopTaskSyncLoop = () =>
    Effect.gen(function* () {
      if (!taskSyncLoop) {
        yield* writeHostLifecycleLog(lifecycleLogger, "info", "No task sync loop is running");
        return;
      }
      yield* taskSyncLoop.stop();
      taskSyncLoop = null;
      yield* writeHostLifecycleLog(lifecycleLogger, "info", "Task sync loop stopped");
    });

  return {
    initialize: () =>
      Effect.gen(function* () {
        yield* initializeAdmission();
        yield* startupSweep();
        yield* initializeMessageQueues();
        // Coverage starts before any runtime, so no agent can commit a change before it.
        yield* autopilot.initialize();
        // The runner starts its own parts, such as its shared runtimes, in its own order.
        if (runner) yield* runner.start();
        yield* notifications.initialize();
        yield* sessionSnoozes.initialize();
        // A due run uses the notifications and the snoozes.
        yield* routines.initialize();
        taskSyncLoop = yield* taskSyncService.startTaskSyncLoop();
        yield* runnerGitRefresh.start();
        yield* branchAutoUpdates.start();
      }),
    dispose: () =>
      Effect.gen(function* () {
        unsubscribeImportCatalogs();
        const loggingFailures: HostOperationError[] = [];
        const startLogResult = yield* Effect.result(
          writeHostLifecycleLog(lifecycleLogger, "info", "Shutting down OpenDucktor host services"),
        );
        if (startLogResult._tag === "Failure") {
          loggingFailures.push(startLogResult.failure);
        }
        const shutdownResult = yield* Effect.result(
          runShutdownSteps(
            [
              // Autopilot stops before the launches and notifications that its attempts use.
              { label: "Autopilot", run: autopilot.dispose },
              // The Routines stop before the launches. A run that still starts stays saved as
              // starting, and the next host start settles it.
              { label: "Routines", run: routines.dispose },
              // The runner stops the work that gives results to the server, such as the
              // auto-resume. The session commands and runtimes that the auto-resume uses still
              // run.
              ...(runner ? [{ label: "runner work", runGroup: runner.quiesce }] : []),
              // The snoozes send their notifications through the notification service.
              { label: "session snoozes", run: sessionSnoozes.dispose },
              { label: "notifications", run: notifications.dispose },
              { label: "workspace session imports", run: shutdownWorkspaceImports },
              // Subagent launches settle on the message delivery workers.
              { label: "subagents", run: shutdownSubagents },
              { label: "session launches", run: shutdownSessionLaunches },
              { label: "queued message deliveries", run: shutdownMessageDeliveries },
              { label: "workspace session renames", run: shutdownWorkspaceSessionPersistence },
              { label: "task sync loop", run: stopTaskSyncLoop },
              { label: "automatic branch updates", run: () => branchAutoUpdates.shutdown() },
              { label: "runner Git refresh", run: () => runnerGitRefresh.shutdown() },
              // Detection passes read the task store, so they stop before it closes.
              { label: "merge detection", run: () => mergeDetection.shutdown() },
              { label: "Azure DevOps sign-in", run: () => azureDevOpsConnection.shutdown() },
              { label: "Workspace provider setup", run: () => workspaceProviderSetup.shutdown() },
              // The runner stops its runtimes and its other work after the session launches.
              // The runner work ends before the task store closes.
              ...(runner ? [{ label: "runner services", runGroup: runner.stop }] : []),
              { label: "task asset staging", run: () => taskAssetStagingService.shutdownCleanup() },
              // The facts and subagent links are saved before the store closes, also without a runner.
              { label: "session fact journal", run: drainSessionFacts },
              assets.taskStoreConnectionShutdownStep,
              // The runner closes its store after the server applied the last runner facts. The
              // runner link closes last.
              ...(runner ? [{ label: "runner resources", runGroup: runner.close }] : []),
            ],
            lifecycleLogger,
          ),
        );
        if (shutdownResult._tag === "Success") {
          const completeLogResult = yield* Effect.result(
            writeHostLifecycleLog(lifecycleLogger, "info", "OpenDucktor host services stopped"),
          );
          if (completeLogResult._tag === "Failure") {
            loggingFailures.push(completeLogResult.failure);
          }
        }
        const [loggingFailure] = loggingFailures;
        if (shutdownResult._tag === "Failure") {
          const { failure } = shutdownResult;
          if (!loggingFailure) return yield* failure;
          return yield* new HostOperationError({
            operation: "host.dispose",
            message: `${failure.message}\nLifecycle logging: ${loggingFailure.message}`,
            cause: failure,
            details: { shutdownFailure: failure, loggingFailures },
          });
        }
        if (loggingFailures.length === 1 && loggingFailure) {
          return yield* Effect.fail(loggingFailure);
        }
        if (loggingFailures.length > 1) {
          return yield* Effect.fail(
            new HostOperationError({
              operation: "host.dispose",
              message: loggingFailures.map((failure) => failure.message).join("\n"),
              cause: loggingFailures[0],
              details: { loggingFailures },
            }),
          );
        }
      }),
  };
};
