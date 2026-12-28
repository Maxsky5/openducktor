import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { describe, expect, mock, test } from "bun:test";
import type { AgentFileSearchResult } from "@openducktor/core";
import { createHostRuntimeCatalogOperations } from "./runtime-catalog-operations";

const fileSearchResultsFixture: AgentFileSearchResult[] = [
  {
    id: "src/main.ts",
    path: "src/main.ts",
    name: "main.ts",
    kind: "code",
  },
];

describe("runtime-catalog", () => {
  test("loads repo file search from runtime working-directory coordinates", async () => {
    const agentRuntimeSearchFiles = mock(async () => fileSearchResultsFixture);
    const operations = createHostRuntimeCatalogOperations({
      agentRuntimeLoadCatalog: async () => {
        throw new Error("Not used");
      },
      agentRuntimeSearchFiles,
    });

    await expect(
      operations.loadRepoRuntimeFileSearch(
        {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "workspace-1",
          runtimeKind: "opencode",
          workingDirectory: "/tmp/repo/worktree",
        },
        "src",
      ),
    ).resolves.toEqual(fileSearchResultsFixture);
    expect(agentRuntimeSearchFiles).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "opencode",
      workingDirectory: "/tmp/repo/worktree",
      query: "src",
    });
  });
});
