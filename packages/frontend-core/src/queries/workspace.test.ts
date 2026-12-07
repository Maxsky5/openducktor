import { describe, expect, test } from "bun:test";
import { repoConfigSchema } from "@openducktor/contracts";
import { toRepoSettingsInput } from "./workspace";

describe("toRepoSettingsInput", () => {
  test("preserves runtimeProfileId on defaultModel and role agentDefaults", () => {
    const config = repoConfigSchema.parse({
      workspaceId: "repo-1",
      workspaceName: "Repo",
      repoPath: "/repo",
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
    expect(result.agentDefaults.spec).toBeNull();
  });
});
