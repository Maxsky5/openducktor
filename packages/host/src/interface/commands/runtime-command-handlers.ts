import {
  agentSessionStopTargetSchema,
  type HostMcpBridgeStatus,
  runtimeKindInputSchema,
  runnerRefSchema,
  runtimeRestartInputSchema,
} from "@openducktor/contracts";
import type { RunnerRuntimeService } from "../../application/runtimes/host-runtime-service";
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

export const createRuntimeCommandHandlers = (taskSessionStopService: TaskSessionStopService) =>
  ({
    agent_session_stop: (args) =>
      taskSessionStopService.agentSessionStop(parseAgentSessionStopInput(args)),
  }) satisfies HostCommandHandlerDefinitions;

/**
 * Runs the status and the lifecycle commands of the shared runtimes on the runner. The status
 * includes the MCP host bridge of the runner.
 */
export const createRuntimeLifecycleCommandHandlers = (
  runtime: Pick<RunnerRuntimeService, "snapshot" | "requireRuntime" | "restartImpact" | "restart">,
  mcpBridge: { status(): HostMcpBridgeStatus },
) =>
  ({
    runtime_status: (args) => {
      parseCommandInput(runnerRefSchema, args, "runtime_status");
      return runtime
        .snapshot()
        .pipe(Effect.map((snapshot) => ({ ...snapshot, mcpBridge: mcpBridge.status() })));
    },
    runtime_require: (args) => {
      const input = parseCommandInput(runtimeKindInputSchema, args, "runtime_require");
      return runtime.requireRuntime(input.runtimeKind, input.runtimeProfileId);
    },
    runtime_restart_impact: (args) => {
      const input = parseCommandInput(runtimeKindInputSchema, args, "runtime_restart_impact");
      return runtime.restartImpact(input.runtimeKind, input.runtimeProfileId);
    },
    runtime_restart: (args) => {
      const input = parseCommandInput(runtimeRestartInputSchema, args, "runtime_restart");
      return runtime.restart(input.runtimeKind, input.confirmation, input.runtimeProfileId);
    },
  }) satisfies HostCommandHandlerDefinitions;
