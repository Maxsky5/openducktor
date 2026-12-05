import {
  agentSessionStopTargetSchema,
  type HostMcpBridgeStatus,
  runtimeKindInputSchema,
  runtimeRestartInputSchema,
} from "@openducktor/contracts";
import type { HostRuntimeService } from "../../application/runtimes/host-runtime-service";
import type { TaskSessionStopService } from "../../application/tasks/task-session-stop-service";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import {
  commandInputRecordSchema,
  type HostCommandArgs,
  parseCommandInput,
  requireRecord,
} from "./command-inputs";

const parseAgentSessionStopInput = (args: HostCommandArgs) => {
  const record = requireRecord(
    commandInputRecordSchema.safeParse(args),
    "agent_session_stop input",
  );
  const parsed = agentSessionStopTargetSchema.safeParse(record.request);
  if (parsed.success) return parsed.data;
  throw new HostValidationError({
    message: `agent_session_stop input.request is invalid: ${parsed.error.message}`,
    field: "request",
    cause: parsed.error,
  });
};

export const createRuntimeCommandHandlers = (
  taskSessionStopService: TaskSessionStopService,
  hostRuntimeService: HostRuntimeService,
  mcpBridgeStatus: () => HostMcpBridgeStatus,
) =>
  ({
    agent_session_stop: (args) =>
      taskSessionStopService.agentSessionStop(parseAgentSessionStopInput(args)),
    runtime_status: () =>
      hostRuntimeService
        .snapshot()
        .pipe(Effect.map((snapshot) => ({ ...snapshot, mcpBridge: mcpBridgeStatus() }))),
    runtime_require: (args) => {
      const input = parseCommandInput(runtimeKindInputSchema, args, "runtime_require");
      return hostRuntimeService.requireRuntime(input.runtimeKind, input.runtimeProfileId);
    },
    runtime_restart_impact: (args) => {
      const input = parseCommandInput(runtimeKindInputSchema, args, "runtime_restart_impact");
      return hostRuntimeService.restartImpact(input.runtimeKind, input.runtimeProfileId);
    },
    runtime_restart: (args) => {
      const input = parseCommandInput(runtimeRestartInputSchema, args, "runtime_restart");
      return hostRuntimeService.restart(
        input.runtimeKind,
        input.confirmation,
        input.runtimeProfileId,
      );
    },
  }) satisfies HostCommandHandlerDefinitions;
