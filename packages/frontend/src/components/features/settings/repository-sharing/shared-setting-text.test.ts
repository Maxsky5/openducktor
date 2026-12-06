import { describe, expect, test } from "bun:test";
import { promptOverrideKey, repositoryRoleId } from "@openducktor/contracts";
import {
  type SharedSettingNames,
  sharedSettingLabel,
  sharedValueText,
} from "./shared-setting-text";

const names: SharedSettingNames = {
  model: ({ modelId }) => `Model ${modelId}`,
  role: (roleId) => `Role ${roleId}`,
  prompt: (key) => `Prompt ${key}`,
};

describe("shared setting text", () => {
  test("names a role and a prompt with their labels", () => {
    const role = repositoryRoleId("repo", "bug-flow", "triager");
    expect(sharedSettingLabel({ name: "agentDefaults", entry: role }, names)).toBe(
      `Model default · Role ${role}`,
    );
    const prompt = promptOverrideKey({ ownerKind: "role", ownerId: "build", promptId: "kickoff" });
    expect(sharedSettingLabel({ name: "promptAppends", entry: prompt }, names)).toBe(
      `Prompt append · Prompt ${prompt}`,
    );
  });

  test("shows one short line of each value", () => {
    expect(
      sharedValueText({ name: "defaultTargetBranch" }, { remote: "origin", branch: "main" }, names),
    ).toBe("origin/main");
    expect(
      sharedValueText(
        { name: "defaultModel" },
        { runtimeKind: "claude", providerId: "claude", modelId: "opus" },
        names,
      ),
    ).toBe("Model opus");
    expect(sharedValueText({ name: "worktreeCopyPaths" }, [], names)).toBe("None");
    expect(
      sharedValueText(
        { name: "promptOverrides", entry: "x" },
        { template: `${"a".repeat(80)}\nmore`, baseVersion: 1, enabled: true },
        names,
      ),
    ).toBe(`${"a".repeat(59)}…`);
    expect(
      sharedValueText(
        { name: "promptAppends", entry: "x" },
        { text: "Rules", enabled: false },
        names,
      ),
    ).toBe("Off");
  });
});
