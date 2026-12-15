import { loadTaskSessions } from "./support/task-sessions";
import { resolveRuntimeProfileId, type AgentSessionStopTarget } from "@openducktor/contracts";
import { Effect } from "effect";
import { hasSameAgentSessionIdentity } from "../../domain/agent-session-identity";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { RuntimeRegistryCallsPort } from "../../ports/runtime-registry-port";
import type { SessionLaunchRuntimePort } from "../../ports/session-launch-runtime-port";
import type { AgentMessageDeliveryService } from "../agent-sessions/agent-message-delivery-service";
import type { SubagentCoordinator } from "../subagents/subagent-coordinator";
import type { TaskStorePort, TaskStoreError } from "../../ports/task-repository-ports";
import type { RuntimeDefinitionsService } from "../runtimes/runtime-definitions-service";
import { resolveRuntimeDescriptor } from "../runtimes/runtime-request-resolution";

type TaskSessionStopError = HostError | TaskStoreError;

export type TaskSessionStopService = {
  /** Stops the native session of one task session in its shared runtime. */
  agentSessionStop(
    input: AgentSessionStopTarget,
  ): Effect.Effect<{ ok: boolean }, TaskSessionStopError>;
};

const loadTargetSession = (
  taskReader: Pick<TaskStorePort, "listAgentSessionsForTasks">,
  request: AgentSessionStopTarget,
) =>
  Effect.gen(function* () {
    const { workspaceId, taskId } = request;
    const sessions = yield* loadTaskSessions(taskReader, { workspaceId, taskId });
    const session = sessions.find((entry) => hasSameAgentSessionIdentity(entry, request));
    if (!session) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "session",
          message: `Agent session ${request.externalSessionId} (${request.runtimeKind}, ${request.workingDirectory}) was not found for task ${taskId}`,
          details: {
            workspaceId,
            taskId,
            externalSessionId: request.externalSessionId,
            runtimeKind: request.runtimeKind,
            workingDirectory: request.workingDirectory,
          },
        }),
      );
    }
    return session;
  });

export const createTaskSessionStopService = ({
  runtimeDefinitionsService,
  sessionControls,
  taskReader,
}: {
  runtimeDefinitionsService: RuntimeDefinitionsService;
  sessionControls: Pick<SessionLaunchRuntimePort, "read" | "stopSession"> & {
    withDescendants: SubagentCoordinator["withDescendants"];
    pauseForStop: AgentMessageDeliveryService["pauseForStop"];
    stopDetached: RuntimeRegistryCallsPort["stopSession"];
  };
  taskReader: Pick<TaskStorePort, "listAgentSessionsForTasks">;
}): TaskSessionStopService => ({
  agentSessionStop(input) {
    return Effect.gen(function* () {
      yield* resolveRuntimeDescriptor(runtimeDefinitionsService, input.runtimeKind);
      const session = yield* loadTargetSession(taskReader, input);
      const target = {
        runtimeKind: input.runtimeKind,
        runtimeProfileId: resolveRuntimeProfileId(session.runtimeKind, session.runtimeProfileId),
        externalSessionId: session.externalSessionId,
        workingDirectory: session.workingDirectory,
      };
      const ref = { ...target, workspaceId: input.workspaceId, runnerId: session.runnerId };
      const observed = yield* sessionControls.read(ref);
      if (observed.type === "live") {
        yield* sessionControls.stopSession(ref);
      } else {
        // A saved session can still run in a shared runtime without a live attachment.
        yield* sessionControls.withDescendants(ref, (stopChildren) =>
          Effect.gen(function* () {
            yield* stopChildren(ref);
            yield* sessionControls.pauseForStop(ref);
            yield* sessionControls.stopDetached(target);
          }),
        );
      }
      return { ok: true };
    });
  },
});
