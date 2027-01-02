import "../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";
import { NO_PROJECT_WORKSPACE_ID } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { UNUSED_NO_PROJECT_WORKSPACE } from "../workspaces/workspace-functions";
import { workspaceAccessRef } from "../workspaces/workspace-runner";
import { useSessionMcpOptions } from "./session-mcp-queries";

test("a No project draft reads the MCP servers of the user account without a folder", async () => {
  const sessionMcpOptions = mock<HostClient["sessionMcpOptions"]>(async () => ({
    runtimeKind: "codex",
    workingDirectory: "/data",
    servers: [],
    note: null,
  }));
  const agentAssetsMcpConnections = mock<HostClient["agentAssetsMcpConnections"]>(async () => ({
    runtimeKind: "codex",
    servers: [],
  }));
  const connection = createTestClientConnection({
    client: { sessionMcpOptions, agentAssetsMcpConnections },
  });
  const workspace = workspaceAccessRef(UNUSED_NO_PROJECT_WORKSPACE, TEST_RUNNER_ID);
  const target = { workingDirectory: null };
  const { unmount } = renderHook(
    () => useSessionMcpOptions({ workspace, runtimeKind: "codex", target }),
    {
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  await waitFor(() => expect(agentAssetsMcpConnections).toHaveBeenCalledTimes(1));
  const scope = { runnerId: TEST_RUNNER_ID, workspace: { workspaceId: NO_PROJECT_WORKSPACE_ID } };
  expect(agentAssetsMcpConnections.mock.calls).toEqual([[{ ...scope, runtimeKind: "codex" }]]);
  expect(sessionMcpOptions.mock.calls).toEqual([[{ ...scope, runtimeKind: "codex", target }]]);
  unmount();
  await connection.dispose();
});
