import { expect, mock, test } from "bun:test";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { createWorkspace, type NewWorkspace } from "./create-workspace";

test("each clone attempt reads one fresh catalog and a retry respects a saved workspace", async () => {
  const input: NewWorkspace = {
    workspaceId: "demo",
    workspaceName: "Demo",
    branch: "main",
    source: {
      kind: "clone",
      runnerId: TEST_RUNNER_ID,
      destination: "/projects/demo",
      repository: { provider: "github", url: "https://github.com/example/demo.git" },
    },
  };
  const begin = mock(async () => {
    throw new Error("Connection interrupted");
  });
  let saved = false;
  const catalog = mock(async () => ({
    catalogRevision: saved ? 2 : 1,
    openWorkspaces: saved ? [createWorkspaceRecordFixture({ workspaceId: input.workspaceId })] : [],
    closedWorkspaces: [],
    incompleteRemovals: [],
  }));
  const connection = createTestClientConnection({
    client: {
      workspaceCatalogGet: catalog,
      filesystemResolvePath: async () => null,
      workspaceProviderSetupBegin: begin,
    },
  });
  try {
    const attempt = () => createWorkspace(connection.queryClient, input);
    await expect(attempt()).rejects.toThrow("Connection interrupted");
    expect(catalog).toHaveBeenCalledTimes(1);
    saved = true;
    await expect(attempt()).rejects.toThrow("workspace ID is in use");
    expect(catalog).toHaveBeenCalledTimes(2);
    expect(begin).toHaveBeenCalledTimes(1);
  } finally {
    await connection.dispose();
  }
});
