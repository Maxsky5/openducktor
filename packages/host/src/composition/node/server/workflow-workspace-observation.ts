import { observeOnlineRunner } from "../../../application/runners/observe-online-runner";
import { onlineCheckoutIds, type RunnerRegistryPort } from "../../../ports/runner-registry-port";
import type { AgentSessionLiveEnvelope } from "@openducktor/contracts";
import { Effect } from "effect";
import type { WorkspaceAdmissionService } from "../../../application/workspaces/workspace-admission-service";
import type { AgentSessionLiveStateService } from "../../../application/agent-sessions/agent-session-live-state-service";
import {
  toHostOperationError,
  type HostError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";

type RunBackground = (work: Effect.Effect<void, HostError>) => void;

export const createWorkflowWorkspaceObservation =
  (
    live: Pick<AgentSessionLiveStateService, "refresh">,
    report: (failure: HostOperationErrorAggregate) => Effect.Effect<void>,
    runBackground: RunBackground,
    registry: RunnerRegistryPort,
  ) =>
  (workspaceId: string) =>
    runBackground(
      onlineCheckoutIds(registry, workspaceId).pipe(
        Effect.flatMap((ids) =>
          Effect.forEach(
            ids,
            (runnerId) =>
              observeOnlineRunner(
                registry,
                { runnerId, workspaceId },
                live.refresh({ runnerId, workspaceId }),
              ),
            { discard: true },
          ),
        ),
        Effect.catch((cause) => report(toHostOperationError(cause, "workflow.observe-workspace"))),
      ),
    );

type TaskSessions = ReturnType<
  typeof import("./node-task-session-services").createNodeTaskSessionServices
>;
/**
 * The session operations of the server read the live changes that a runner published. They ran
 * in the background before the runner link too, so the order at the clients stays the same.
 */
export const createWorkflowOperationObserver =
  (
    commands: Pick<TaskSessions["agentSessionCommandService"], "observeOperation">,
    runBackground: RunBackground,
  ) =>
  (envelope: AgentSessionLiveEnvelope) => {
    if (
      envelope.type === "snapshot" ||
      envelope.type === "session_upsert" ||
      (envelope.type === "transcript_event" && envelope.event.type === "user_message")
    )
      runBackground(commands.observeOperation(envelope));
  };
export const workflowShutdown = (
  launches: Pick<
    import("../../../application/agent-sessions/session-launch-types").SessionLaunchControls,
    "shutdown"
  >,
  commands: TaskSessions["agentSessionCommandService"],
  services: TaskSessions,
) =>
  launches
    .shutdown()
    .pipe(
      Effect.ensuring(commands.shutdownOperations()),
      Effect.ensuring(services.shutdownCompletionOperations()),
    );

/** Observe admitted workspaces before native runtimes can publish pending work. */
export const createWorkflowObservationInitializer =
  (
    admission: Pick<WorkspaceAdmissionService, "initialize">,
    live: Pick<AgentSessionLiveStateService, "refresh">,
  ) =>
  () =>
    admission.initialize().pipe(
      Effect.flatMap(({ openWorkspaces }) =>
        Effect.forEach(
          openWorkspaces.flatMap(({ workspaceId, checkouts }) =>
            checkouts.flatMap(({ runnerId, checkout }) =>
              checkout ? [{ workspaceId, runnerId }] : [],
            ),
          ),
          (scope) => live.refresh(scope),
          { discard: true },
        ).pipe(
          Effect.mapError((cause) => toHostOperationError(cause, "host.initialize-observation")),
        ),
      ),
    );
