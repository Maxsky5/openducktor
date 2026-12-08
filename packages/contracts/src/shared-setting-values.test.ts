import { describe, expect, test } from "bun:test";
import { promptOverrideKey } from "./prompt-schemas";
import { repositoryRoleId, repositoryWorkflowId } from "./repository-workflow-ids";
import {
  sharedRepoSettingsFileSchema,
  type SharedRepoSettingsFile,
} from "./shared-repo-settings-schemas";
import { parseSharedSettingsText } from "./shared-repo-settings-text";
import {
  sharedFileEntries,
  sharedSettingFileValue,
  withSharedSettingFileValue,
} from "./shared-setting-values";

const model = (modelId: string) => ({ runtimeKind: "opencode" as const, providerId: "p", modelId });
const roleId = repositoryRoleId("repo", "bug-flow", "triager");
const workflowPrompt = promptOverrideKey({
  ownerKind: "workflow",
  ownerId: repositoryWorkflowId("repo", "bug-flow"),
  promptId: "rules",
});
const override = { template: "Rules", baseVersion: 1, enabled: true };
const fileOverride = { template: "Rules", baseVersion: 1 };

describe("shared setting values of a settings file", () => {
  test("a scalar setting reads, writes, and leaves the file", () => {
    const file = withSharedSettingFileValue(
      { version: 1 },
      "repo",
      { name: "branchPrefix" },
      "team",
    );
    expect(file).toEqual({ version: 1, branchPrefix: "team" });
    expect(sharedSettingFileValue(file, "repo", { name: "branchPrefix" })).toBe("team");
    expect(withSharedSettingFileValue(file, "repo", { name: "branchPrefix" }, undefined)).toEqual({
      version: 1,
    });
  });

  test("a model leaves out the empty variant, profile, and speed that a settings form keeps", () => {
    const formModel = { ...model("m"), variant: "", profileId: "", speed: "" };
    const target = { name: "agentDefaults", entry: "planner" } as const;
    const file = withSharedSettingFileValue({ version: 1 }, "repo", target, formModel);
    expect(file).toEqual({ version: 1, agentDefaults: { planner: model("m") } });
    expect(
      withSharedSettingFileValue({ version: 1 }, "repo", { name: "defaultModel" }, formModel),
    ).toEqual({ version: 1, defaultModel: model("m") });
    expect(sharedRepoSettingsFileSchema.safeParse(file).success).toBe(true);
  });

  test("a top-level entry keeps its host key", () => {
    const target = { name: "agentDefaults", entry: "build" } as const;
    const file = withSharedSettingFileValue({ version: 1 }, "repo", target, model("m"));
    expect(file).toEqual({ version: 1, agentDefaults: { build: model("m") } });
    expect(sharedSettingFileValue(file, "repo", target)).toEqual(model("m"));
  });

  test("entries of a repository workflow go to its settings with authored IDs", () => {
    let file: SharedRepoSettingsFile = { version: 1 };
    file = withSharedSettingFileValue(
      file,
      "repo",
      { name: "agentDefaults", entry: roleId },
      model("m"),
    );
    file = withSharedSettingFileValue(
      file,
      "repo",
      { name: "promptOverrides", entry: workflowPrompt },
      override,
    );
    expect(file).toEqual({
      version: 1,
      workflowSettings: {
        "bug-flow": {
          agentDefaults: { triager: model("m") },
          promptOverrides: { workflow: { "bug-flow": { rules: fileOverride } } },
        },
      },
    });
    expect(
      sharedSettingFileValue(file, "repo", { name: "promptOverrides", entry: workflowPrompt }),
    ).toEqual(override);
    expect(sharedSettingFileValue(file, "repo", { name: "agentDefaults", entry: roleId })).toEqual(
      model("m"),
    );
    expect(sharedFileEntries("repo", file).entries.map(({ entry }) => entry)).toEqual([
      roleId,
      workflowPrompt,
    ]);
  });

  test("removing the last entry of a workflow removes its settings", () => {
    const target = { name: "agentDefaults", entry: roleId } as const;
    const file = withSharedSettingFileValue({ version: 1 }, "repo", target, model("m"));
    expect(withSharedSettingFileValue(file, "repo", target, undefined)).toEqual({ version: 1 });
  });

  test("an entry of a repository workflow or role of another workspace is foreign", () => {
    const otherRole = repositoryRoleId("other", "bug-flow", "triager");
    const otherPrompt = promptOverrideKey({
      ownerKind: "workflow",
      ownerId: repositoryWorkflowId("other", "bug-flow"),
      promptId: "rules",
    });
    const file: SharedRepoSettingsFile = {
      version: 1,
      agentDefaults: { [otherRole]: model("m"), planner: model("p") },
      promptAppends: {
        workflow: { [repositoryWorkflowId("other", "bug-flow")]: { rules: { text: "x" } } },
      },
    };
    const { entries, foreign } = sharedFileEntries("repo", file);
    expect(entries.map(({ entry }) => entry)).toEqual(["planner"]);
    expect(foreign).toEqual([
      { name: "agentDefaults", entry: otherRole, field: `agentDefaults.${otherRole}` },
      {
        name: "promptAppends",
        entry: otherPrompt,
        field: `promptAppends.workflow.${repositoryWorkflowId("other", "bug-flow")}.rules`,
      },
    ]);
  });

  test("a prompt entry nests by owner kind, owner ID, and prompt ID", () => {
    const key = promptOverrideKey({ ownerKind: "role", ownerId: "spec", promptId: "instructions" });
    const target = { name: "promptAppends", entry: key } as const;
    const on = withSharedSettingFileValue({ version: 1 }, "repo", target, {
      text: "Test",
      enabled: true,
    });
    expect(on).toEqual({
      version: 1,
      promptAppends: { role: { spec: { instructions: { text: "Test" } } } },
    });
    expect(sharedSettingFileValue(on, "repo", target)).toEqual({ text: "Test", enabled: true });
    expect(sharedFileEntries("repo", on).entries.map(({ field }) => field)).toEqual([
      "promptAppends.role.spec.instructions",
    ]);
    const off = withSharedSettingFileValue(on, "repo", target, { text: "Test", enabled: false });
    expect(off.promptAppends).toEqual({
      role: { spec: { instructions: { text: "Test", enabled: false } } },
    });
    expect(withSharedSettingFileValue(off, "repo", target, undefined)).toEqual({ version: 1 });
  });

  test("a file with an unknown prompt owner kind names the path", () => {
    const parsed = parseSharedSettingsText(
      JSON.stringify({ version: 1, promptAppends: { team: { spec: { x: { text: "x" } } } } }),
    );
    expect(parsed).toMatchObject({
      ok: false,
      problem: {
        field: "promptAppends.team",
        message: expect.stringContaining('Use the owner kind "role", "workflow", or "feature".'),
      },
    });
  });

  test("a workflow prompt of another owner is unmapped", () => {
    const { entries, unmapped } = sharedFileEntries("repo", {
      version: 1,
      workflowSettings: {
        "bug-flow": { promptAppends: { feature: { naming: { x: { text: "x" } } } } },
      },
    });
    expect(entries).toEqual([]);
    expect(unmapped.map(({ field }) => field)).toEqual([
      "workflowSettings.bug-flow.promptAppends.feature.naming.x",
    ]);
  });
});
