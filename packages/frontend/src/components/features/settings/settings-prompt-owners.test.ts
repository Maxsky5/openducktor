import { describe, expect, test } from "bun:test";
import type { SettingsWorkflowPrompts } from "@openducktor/frontend-core/queries/workflow-prompt-settings";
import type { RepositoryWorkflowFiles } from "./repository-sharing/repository-sharing-context";
import { listedPromptWorkflows } from "./settings-prompt-owners";

const key = (workflowId: string) => `workflow:${workflowId}:workflow.rules`;

const workflow = (id: string, authoredWorkflowId?: string): SettingsWorkflowPrompts => ({
  id,
  title: id,
  ...(authoredWorkflowId && {
    origin: { kind: "repository" as const, workspaceId: "ws", authoredWorkflowId },
  }),
  groups: [
    {
      id: "rules",
      title: "Rules",
      description: "",
      // SAFETY: the listing reads only the key of a prompt.
      templates: [
        { key: key(id) } as SettingsWorkflowPrompts["groups"][number]["templates"][number],
      ],
    },
  ],
});

const workflows = [
  workflow("spec-plan-build"),
  workflow("repository:ws:current", "current"),
  workflow("repository:ws:gone", "gone"),
];
const files = (shared: readonly string[] = []): RepositoryWorkflowFiles => ({
  has: (authoredWorkflowId) => authoredWorkflowId === "current",
  sets: (target) => "entry" in target && shared.includes(target.entry),
});
const noLayers = { overrides: {}, appends: {} };
const listed = (...args: Parameters<typeof listedPromptWorkflows>) =>
  listedPromptWorkflows(...args).map(({ id, workflowGone }) => [id, workflowGone]);

describe("listedPromptWorkflows", () => {
  test("lists host workflows and the repository workflows that the checkout has", () => {
    expect(listed(workflows, files(), noLayers)).toEqual([
      ["spec-plan-build", false],
      ["repository:ws:current", false],
    ]);
  });

  test("keeps a workflow that left the checkout while a prompt has a value, marked", () => {
    const gone = key("repository:ws:gone");
    const append = { overrides: {}, appends: { [gone]: { text: "Mine", enabled: true } } };
    const override = {
      overrides: { [gone]: { template: "Mine", baseVersion: 1, enabled: true } },
      appends: {},
    };
    expect(listed(workflows, files(), append)).toContainEqual(["repository:ws:gone", true]);
    expect(listed(workflows, files(), override)).toContainEqual(["repository:ws:gone", true]);
    expect(listed(workflows, files([gone]), noLayers)).toContainEqual(["repository:ws:gone", true]);
  });

  test("lists every workflow before the files are known", () => {
    expect(listed(workflows, null, noLayers).map(([id]) => id)).toEqual([
      "spec-plan-build",
      "repository:ws:current",
      "repository:ws:gone",
    ]);
  });
});
