import { describe, expect, test } from "bun:test";
import { repoConfigSchema } from "@openducktor/contracts";
import { QueryClient } from "@tanstack/react-query";
import {
  toRepoSettingsInput,
  workspaceQueryKeys,
  writeWorkspaceCatalogToQuery,
  writeWorkspaceListToQuery,
} from "./workspace";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { createWorkspaceRecordFixture } from "../test-support/shared-test-fixtures";

describe("toRepoSettingsInput", () => {
  test("preserves runtimeProfileId and gives an empty text for a missing variant or profile", () => {
    const config = repoConfigSchema.parse({
      workspaceId: "repo-1",
      workspaceName: "Repo",
      environment: {},
      checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
      defaultTargetBranch: { remote: "origin", branch: "main" },
      defaultModel: {
        runtimeKind: "claude",
        runtimeProfileId: "claude-work",
        providerId: "anthropic",
        modelId: "claude-sonnet-4-6",
      },
      agentDefaults: {
        build: {
          runtimeKind: "claude",
          runtimeProfileId: "claude-work",
          providerId: "anthropic",
          modelId: "claude-opus-4-6",
          variant: "high",
        },
      },
    });

    const result = toRepoSettingsInput(config);

    expect(result.defaultModel?.runtimeProfileId).toBe("claude-work");
    expect(result.agentDefaults.build?.runtimeProfileId).toBe("claude-work");
    expect(result.defaultModel?.variant).toBe("");
    expect(result.agentDefaults.build?.profileId).toBe("");
    expect(result.agentDefaults.spec).toBeNull();
  });
});

describe("workspace writes during a read", () => {
  const saved = createWorkspaceRecordFixture({ workspaceName: "Saved" });
  const catalog = {
    catalogRevision: 1,
    openWorkspaces: [saved],
    closedWorkspaces: [],
    incompleteRemovals: [],
  };
  const writes = [
    {
      queryKey: workspaceQueryKeys.list(),
      result: [saved],
      write: (client: QueryClient) => writeWorkspaceListToQuery(client, [saved]),
    },
    {
      queryKey: workspaceQueryKeys.catalog(),
      result: catalog,
      write: (client: QueryClient) => writeWorkspaceCatalogToQuery(client, catalog),
    },
  ];

  test.each(writes)("$queryKey keeps the saved result", async ({ queryKey, result, write }) => {
    const client = new QueryClient();
    const read = client.prefetchQuery({ queryKey, queryFn: () => new Promise<never>(() => {}) });

    write(client);
    await read;

    expect(client.getQueryState(queryKey)).toMatchObject({
      status: "success",
      fetchStatus: "idle",
      error: null,
      data: result,
    });
  });
});
