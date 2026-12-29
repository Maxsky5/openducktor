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
  azureDevOpsConnection,
  workspaceProviderSetup,
  runner,
  lifecycleLogger,
  startupSweep,
  taskAssetStagingService,
  taskSyncService,
  mergeDetection,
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
  unsubscribeImportCatalogs: (() => void) | undefined;
  notifications: Pick<NotificationService, "initialize" | "dispose">;
  /** Deletes the past-due snoozes before the host serves commands, then watches the others. */
  sessionSnoozes: {
    initialize(): Effect.Effect<void, TaskStoreError | WorkspaceSettingsError>;
    dispose(): Effect.Effect<void>;
  };
  autopilot: Pick<AutopilotService, "initialize" | "dispose">;
  assets: { taskStoreConnectionShutdownStep: HostShutdownStep };
  azureDevOpsConnection?: Pick<AzureDevOpsConnectionPort, "shutdown"> | undefined;
  workspaceProviderSetup: {
    shutdown(): Effect.Effect<void, import("../../../effect/host-errors").HostError>;
  };
  /** The runner. It starts and stops its own parts in the phases that the server calls. */
  runner: RunnerLifecyclePort | null;
  lifecycleLogger: HostLifecycleLogger;
  startupSweep: () => Effect.Effect<void, TaskStoreError>;
  taskAssetStagingService: Pick<TaskAssetStagingService, "shutdownCleanup">;
  taskSyncService: Pick<TaskSyncService, "startTaskSyncLoop"> | null;
  mergeDetection: Pick<TaskMergeDetectionService, "shutdown">;
}): NodeHostRouterLifecycle => {
  let taskSyncLoop: TaskSyncLoopHandle | null = null;
  let taskAssetStagingSwept = false;
  let queuesInitialized = false;
  let snoozesInitialized = false;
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
        if (!taskAssetStagingSwept) {
          yield* startupSweep();
          taskAssetStagingSwept = true;
        }
        if (!queuesInitialized) {
          yield* initializeMessageQueues();
          queuesInitialized = true;
        }
        // Coverage starts before any runtime, so no agent can commit a change before it.
        yield* autopilot.initialize();
        // The runner starts its own parts, such as its shared runtimes, in its own order.
        if (runner) yield* runner.start();
        yield* notifications.initialize();
        if (!snoozesInitialized) {
          yield* sessionSnoozes.initialize();
          snoozesInitialized = true;
        }
        if (taskSyncService && taskSyncLoop === null) {
          taskSyncLoop = yield* taskSyncService.startTaskSyncLoop();
        }
      }),
    dispose: () =>
      Effect.gen(function* () {
        unsubscribeImportCatalogs?.();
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
              // Detection passes read the task store, so they stop before it closes.
              { label: "merge detection", run: () => mergeDetection.shutdown() },
              ...(azureDevOpsConnection
                ? [{ label: "Azure DevOps sign-in", run: () => azureDevOpsConnection.shutdown() }]
                : []),
              { label: "Workspace provider setup", run: () => workspaceProviderSetup.shutdown() },
              // The runner stops its runtimes and its other work after the session launches.
              // The runner work ends before the task store closes.
              ...(runner ? [{ label: "runner services", runGroup: runner.stop }] : []),
              {
                label: "task asset staging",
                run: () =>
                  taskAssetStagingService.shutdownCleanup().pipe(
                    Effect.mapError(
                      (cause) =>
                        new HostOperationError({
                          operation: "host.dispose.task_assets",
                          message: cause.message,
                          cause,
                        }),
                    ),
                  ),
              },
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
        if (shutdownResult._tag === "Failure" && loggingFailures.length > 0) {
          return yield* Effect.fail(
            new HostOperationError({
              operation: "host.dispose",
              message: `${shutdownResult.failure.message}\nLifecycle logging: ${loggingFailures
                .map((failure) => failure.message)
                .join("\n")}`,
              cause: shutdownResult.failure,
              details: {
                shutdownFailure: shutdownResult.failure,
                loggingFailures,
              },
            }),
          );
        }
        if (shutdownResult._tag === "Failure") {
          return yield* Effect.fail(shutdownResult.failure);
        }
        const [loggingFailure] = loggingFailures;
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
