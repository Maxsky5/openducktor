import type { CodexJsonRpcRequest } from "@openducktor/adapters-codex-app-server";
import { AgentRuntimeQueryError, AgentSessionMessageRefusedError } from "@openducktor/core";
import { Effect, Exit } from "effect";
import {
  causeToHostBoundaryError,
  HostOperationError,
  HostResourceError,
} from "../../effect/host-errors";
import {
  type CodexAppServerPort,
  type CodexAppServerError,
  type CodexAppServerRequestResult,
  CodexAppServerRpcError,
} from "../../ports/codex-app-server-port";
import type { CodexSessionHistoryError } from "../../ports/codex-session-history-error";
import type { CodexSessionHistoryPort } from "../../ports/codex-session-history-port";

export const createCodexRuntimeTransport = (
  port: CodexAppServerPort & CodexSessionHistoryPort,
  runtimeId: string,
) => ({
  request: async (request: CodexJsonRpcRequest) => {
    const operation: Effect.Effect<
      CodexAppServerRequestResult,
      CodexAppServerError | CodexSessionHistoryError
    > =
      request.method === "thread/turns/list"
        ? port.listThreadTurns({ runtimeId, ...request.params })
        : port.request({ runtimeId, ...request });
    const exit = await Effect.runPromiseExit(operation);
    if (Exit.isSuccess(exit)) return exit.value;
    const error = causeToHostBoundaryError(exit.cause);
    if (isTransportLoss(error)) {
      throw new AgentRuntimeQueryError("runtime_unavailable", RUNTIME_UNAVAILABLE_MESSAGE);
    }
    // A JSON-RPC error answer proves that Codex did not take the message or the goal action.
    if (error instanceof CodexAppServerRpcError && REFUSABLE_METHODS.has(request.method)) {
      throw new AgentSessionMessageRefusedError(error);
    }
    throw error;
  },
});

const REFUSABLE_METHODS = new Set([
  "turn/start",
  "turn/steer",
  "thread/goal/set",
  "thread/goal/clear",
]);

const TRANSPORT_LOSS_OPERATIONS = new Set([
  "codexAppServerTransport.ensureOpen",
  "codexAppServerTransport.childProcess",
  "codexAppServerTransport.sendMessage",
  "codexAppServerTransport.close",
  "codexAppServerTransport.rejectPendingRequestsForShutdown",
]);

const RUNTIME_UNAVAILABLE_MESSAGE =
  "The Codex runtime is not reachable. Start the runtime and retry.";

/**
 * Pending requests wrap a transport-loss failure with the request operation, so
 * walk the cause chain. RPC errors and request timeouts keep the transport alive
 * and stay isolated to the caller.
 */
const isTransportLoss = (cause: unknown): boolean => {
  const visited = new Set<unknown>();
  let current: unknown = cause;
  while (current instanceof Error && !visited.has(current)) {
    visited.add(current);
    if (current instanceof HostResourceError) {
      if (current.resource === "codexAppServerTransport") {
        return true;
      }
    } else if (
      current instanceof HostOperationError &&
      TRANSPORT_LOSS_OPERATIONS.has(current.operation)
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
};
