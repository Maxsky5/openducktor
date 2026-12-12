import type { OpenCodeRuntimeConnection } from "./types";
import {
  createOpenCodeClient,
  createOpenCodeRequester,
  type OperationIdentity,
} from "./opencode-client";

/** A native session that the runtime registry stops or reads. */
type ProbeTarget = OperationIdentity & { readonly externalSessionId: string };

/** Registry operations share the owned standalone connection. */
export const createOpenCodeRuntimeProbes = (connection: OpenCodeRuntimeConnection) => {
  const requester = createOpenCodeRequester(createOpenCodeClient(connection), connection.redact);
  const { client } = requester;
  const verify = (ref: ProbeTarget, operation: string) =>
    requester.request(ref, operation, async () => {
      await requester.readMigration(ref, operation);
      return requester.verifySession(
        await client.session.get({ sessionID: ref.externalSessionId }),
        ref,
      );
    });
  return {
    stopSession: async (ref: ProbeTarget) => {
      await verify(ref, "interrupt the conversation");
      await requester.request(ref, "interrupt the conversation", () =>
        client.session.interrupt({ sessionID: ref.externalSessionId }),
      );
    },
    probeSessionStatus: async (ref: ProbeTarget) => {
      await verify(ref, "read live status");
      const [active, inbox] = await requester.request(ref, "read live status", () =>
        Promise.all([
          client.session.active(),
          client.session.inbox.list({ sessionID: ref.externalSessionId }),
        ]),
      );
      return {
        supported: true,
        hasLiveSession: Boolean(active[ref.externalSessionId]) || inbox.length > 0,
      };
    },
    probeMcpStatus: async (workingDirectory: string, serverName: string) => {
      const servers = await requester.request({ workingDirectory }, "read MCP status", () =>
        client.mcp.list({ location: { directory: workingDirectory } }),
      );
      const server = servers.data.find((item) => item.name === serverName);
      return {
        supported: true,
        connected: server?.status.status === "connected",
        serverStatus: server?.status.status ?? null,
        toolIds: [],
        detail:
          server?.status.status === "connected"
            ? "OpenCode V2 reports the connection state but does not expose a public tool ID catalog."
            : server && "error" in server.status
              ? requester.redact(server.status.error)
              : `MCP server '${serverName}' is ${server?.status.status ?? "missing"}.`,
        failureKind: server?.status.status === "connected" ? null : ("error" as const),
      };
    },
  };
};
