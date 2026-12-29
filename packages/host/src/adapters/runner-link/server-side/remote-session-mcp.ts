import type { SessionMcpService } from "../../../application/agent-assets/session-mcp-service";
import { HOST_ERRORS } from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import { runnerCaller } from "../link-caller";

/**
 * The session MCP overrides of the server. The runner reads the native MCP files of the session
 * folder, so each resolve is a `sessionMcp.*` operation. The plan returns as JSON, and the server
 * passes it back in the live launch operation.
 */
export const createRemoteSessionMcp = (
  runner: RunnerPort,
): Pick<SessionMcpService, "resolveStrict" | "resolveLenient"> => {
  const call = runnerCaller(runner, HOST_ERRORS);
  return {
    resolveStrict: (input) => call("sessionMcp.resolveStrict", input),
    resolveLenient: (input) => call("sessionMcp.resolveLenient", input),
  };
};
