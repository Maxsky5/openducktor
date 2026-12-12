import { Effect } from "effect";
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
    resolveStrict: (input) =>
      call("sessionMcp.resolveStrict", {
        workspaceId: input.workspaceId,
        runtimeKind: input.runtimeKind,
        runtimeProfileId: input.runtimeProfileId,
        sessionDirectory: input.sessionDirectory,
        overrides: input.overrides,
        inheritedOverrides: input.inheritedOverrides,
      }).pipe(
        Effect.map((result) => ({
          effectiveOverrides: result.effectiveOverrides,
          notices: result.notices,
          plan: result.plan,
        })),
      ),
    resolveLenient: (input) =>
      call("sessionMcp.resolveLenient", {
        workspaceId: input.workspaceId,
        runtimeKind: input.runtimeKind,
        runtimeProfileId: input.runtimeProfileId,
        sessionDirectory: input.sessionDirectory,
        overrides: input.overrides,
        onRuntimeFailure: input.onRuntimeFailure,
      }).pipe(
        Effect.map((result) => ({
          prunedOverrides: result.prunedOverrides,
          changed: result.changed,
          notices: result.notices,
          plan: result.plan,
        })),
      ),
  };
};
