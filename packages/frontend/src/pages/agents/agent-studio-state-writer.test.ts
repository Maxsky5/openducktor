import { describe, expect, test } from "bun:test";
import type { EffectiveRepoConfig } from "@openducktor/contracts";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { repoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { applyWorkspaceAgentStudioStateAction } from "./agent-studio-state-writer";

describe("applyWorkspaceAgentStudioStateAction", () => {
  test("keeps the effective settings in the cache and takes only the saved studio state", async () => {
    const saved = repoConfigFixture({
      branchPrefix: "local",
      agentStudioState: { openTaskIds: ["task-1"] },
    });
    const { queryClient } = createTestClientConnection({
      client: { workspaceApplyAgentStudioStateAction: async () => saved },
    });
    const queryKey = repoConfigQueryOptions("repo").queryKey;
    const effective: EffectiveRepoConfig = {
      ...repoConfigFixture({ branchPrefix: "shared" }),
      blockedSharedSettings: {
        names: ["actions"],
        problem: {
          path: ".openducktor.json",
          message: ".openducktor.json is not valid JSON.",
          nextAction: "Fix the JSON syntax, then save the file.",
        },
      },
    };
    queryClient.setQueryData(queryKey, effective);

    await applyWorkspaceAgentStudioStateAction({
      queryClient,
      workspaceId: "repo",
      action: { type: "ensure_tab", taskId: "task-1" },
    });

    expect(queryClient.getQueryData(queryKey)).toEqual({
      ...effective,
      agentStudioState: { openTaskIds: ["task-1"] },
    });
  });
});
