import { Effect } from "effect";
import type { SessionMcpService } from "../application/agent-assets/session-mcp-service";
import type { RuntimeAgentAssetPort } from "../ports/runtime-agent-asset-port";

const unexpected = (method: string) => () =>
  Effect.die(new Error(`Unexpected agent asset ${method}`));

/** No-op SessionMcpService double for unit tests that do not exercise MCP server resolution. */
export const passthroughSessionMcpService = (): Pick<
  SessionMcpService,
  "resolveStrict" | "resolveLenient"
> => ({
  resolveStrict: ({ overrides }) =>
    Effect.succeed({ effectiveOverrides: overrides, notices: [], plan: undefined }),
  resolveLenient: ({ overrides }) =>
    Effect.succeed({
      prunedOverrides: overrides,
      changed: false,
      notices: [],
      plan: undefined,
    }),
});

/** The agent assets of a session double that never reads them. */
export const unexpectedAgentAssets = (): RuntimeAgentAssetPort => ({
  runtimeKind: "opencode",
  list: unexpected("list"),
  stores: unexpected("stores"),
  assetsChanged: () => {
    throw new Error("Unexpected agent asset assetsChanged");
  },
  validateName: () => {
    throw new Error("Unexpected agent asset validateName");
  },
  nativeFields: { skill: [], subagent: [], mcp_server: [] },
  setEnabled: unexpected("setEnabled"),
  keepOffState: unexpected("keepOffState"),
  mcpConnections: unexpected("mcpConnections"),
  sessionMcpServers: unexpected("sessionMcpServers"),
  startMcpSignIn: unexpected("startMcpSignIn"),
});
