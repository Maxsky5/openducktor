import { Effect } from "effect";
import type { RuntimeAgentAssetPort } from "../ports/runtime-agent-asset-port";

const unexpected = (method: string) => () =>
  Effect.die(new Error(`Unexpected agent asset ${method}`));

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
  startMcpSignIn: unexpected("startMcpSignIn"),
});
