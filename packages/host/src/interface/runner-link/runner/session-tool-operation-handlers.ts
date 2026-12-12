import type {
  CLAUDE_SESSION_OPERATIONS,
  RUNTIME_ADMISSION_OPERATIONS,
  RunnerOperationResult,
  SESSION_IMPORT_OPERATIONS,
  SESSION_MCP_OPERATIONS,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { toJsonMcpPlan } from "../../../application/agent-assets/session-mcp-launch-plan";
import type { SessionMcpService } from "../../../application/agent-assets/session-mcp-service";
import type { OperationHandlers } from "../runner-link-operations";
import type { AgentSessionLiveAdapterRegistryPort } from "../../../ports/agent-session-live-adapter-port";
import type { ClaudeSessionMetadataPort } from "../../../ports/claude-session-metadata-port";
import type { RunnerRuntimeAdmissionPort } from "../../../ports/runtime-admission-port";
import { createRuntimeAdmissionOperationHandlers } from "./runtime-admission-operation-handlers";
import { createSessionImportOperationHandlers } from "./session-import-operation-handlers";

/** The live session adapters and the runtime admission of the runner. */
export type NodeRunnerSessionAdapters = {
  readonly adapterRegistry: AgentSessionLiveAdapterRegistryPort;
  /** Admits the runtime controls of the runner, and the controls that the server holds. */
  readonly runtimeAdmission: RunnerRuntimeAdmissionPort;
};

/**
 * Runs the session MCP reads, the native Claude metadata reads, the runtime admission holds, and
 * the Workspace Session import reads of the server on the runner.
 */
export const createSessionToolOperationHandlers = (
  sessionMcp: Pick<SessionMcpService, "resolveStrict" | "resolveLenient">,
  claudeSessionMetadata: ClaudeSessionMetadataPort,
  live: NodeRunnerSessionAdapters,
): OperationHandlers<
  typeof CLAUDE_SESSION_OPERATIONS &
    typeof SESSION_MCP_OPERATIONS &
    typeof RUNTIME_ADMISSION_OPERATIONS &
    typeof SESSION_IMPORT_OPERATIONS
> => ({
  "claudeSessions.readWorkingDirectories": ({ externalSessionIds }) =>
    claudeSessionMetadata.readWorkingDirectories(externalSessionIds).pipe(
      Effect.map((reads) => ({
        reads: [...reads].map(([externalSessionId, read]) =>
          read.kind === "read"
            ? { kind: "read" as const, externalSessionId, directory: read.directory }
            : {
                kind: "failed" as const,
                externalSessionId,
                operation: read.error.operation,
                message: read.error.message,
              },
        ),
      })),
    ),
  // The plans cross the link as JSON, and the results omit the fields that they lack.
  "sessionMcp.resolveStrict": (input) =>
    sessionMcp.resolveStrict(input).pipe(
      Effect.map(({ effectiveOverrides, notices, plan }) => {
        const result: RunnerOperationResult<"sessionMcp.resolveStrict"> = {
          notices: [...notices],
        };
        if (effectiveOverrides !== undefined) result.effectiveOverrides = effectiveOverrides;
        if (plan !== undefined) result.plan = toJsonMcpPlan(plan);
        return result;
      }),
    ),
  "sessionMcp.resolveLenient": (input) =>
    sessionMcp.resolveLenient(input).pipe(
      Effect.map(({ prunedOverrides, changed, notices, plan }) => {
        const result: RunnerOperationResult<"sessionMcp.resolveLenient"> = {
          changed,
          notices: [...notices],
        };
        if (prunedOverrides !== undefined) result.prunedOverrides = prunedOverrides;
        if (plan !== undefined) result.plan = toJsonMcpPlan(plan);
        return result;
      }),
    ),
  ...createRuntimeAdmissionOperationHandlers(live.runtimeAdmission),
  ...createSessionImportOperationHandlers(live.adapterRegistry),
});
