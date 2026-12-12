import { loadTaskSessions } from "./support/task-sessions";
import { resolveRuntimeProfileId, type AgentSessionStopTarget } from "@openducktor/contracts";
import { Effect } from "effect";
import { hasSameAgentSessionIdentity } from "../../domain/agent-session-identity";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { RuntimeRegistryPort } from "../../ports/runtime-registry-port";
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
  taskId: string,
  request: AgentSessionStopTarget,
) =>
  Effect.gen(function* () {
    const sessions = yield* loadTaskSessions(taskReader, {
      workspaceId: request.workspaceId,
      taskId,
    });
    const session = sessions.find((entry) => hasSameAgentSessionIdentity(entry, request));
    if (!session) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "session",
          message: `Agent session ${request.externalSessionId} (${request.runtimeKind}, ${request.workingDirectory}) was not found for task ${taskId}`,
          details: {
            workspaceId: request.workspaceId,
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
  runtimeRegistry,
  taskReader,
}: {
  runtimeDefinitionsService: RuntimeDefinitionsService;
  runtimeRegistry: Pick<RuntimeRegistryPort, "stopSession">;
  taskReader: Pick<TaskStorePort, "listAgentSessionsForTasks">;
}): TaskSessionStopService => ({
  agentSessionStop(input) {
    return Effect.gen(function* () {
      yield* resolveRuntimeDescriptor(runtimeDefinitionsService, input.runtimeKind);
      const session = yield* loadTargetSession(taskReader, input.taskId, input);
      yield* runtimeRegistry.stopSession({
        runtimeKind: input.runtimeKind,
        runtimeProfileId: resolveRuntimeProfileId(session.runtimeKind, session.runtimeProfileId),
        externalSessionId: session.externalSessionId,
        workingDirectory: session.workingDirectory,
      });
      return { ok: true };
    });
  },
});
