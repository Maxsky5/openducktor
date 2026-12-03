import { describe, expect, test } from "bun:test";
import {
  appendWorkflowEditorContext,
  splitWorkflowEditorContext,
  stripWorkflowEditorContext,
} from "./workflow-designer-schemas";
import {
  customAgentRoleSchema,
  workspaceSessionRoleSnapshotSchema,
} from "./workspace-session-schemas";

const context = {
  workflowId: "bug-fix",
  name: "Bug fix",
  source: "custom",
  hasDraft: true,
  version: null,
} as const;

describe("workflow editor chat context", () => {
  test("splits the context that it appended", () => {
    const text = appendWorkflowEditorContext("Add a QA state.", context);
    expect(splitWorkflowEditorContext(text)).toEqual({ text: "Add a QA state.", context });
    expect(stripWorkflowEditorContext(`${text}\n`)).toBe("Add a QA state.");
    expect(text).toContain('<openducktor_workflow_context version="1">{"workflowId":"bug-fix"');
  });

  test("keeps text whose trailing block is not a valid context", () => {
    const invalid =
      'Look <openducktor_workflow_context>{"workflowId":""}</openducktor_workflow_context>';
    expect(splitWorkflowEditorContext(invalid)).toEqual({ text: invalid, context: null });
    const broken = "Look <openducktor_workflow_context>{</openducktor_workflow_context>";
    expect(stripWorkflowEditorContext(broken)).toBe(broken);
    const unversioned = `Look <openducktor_workflow_context>${JSON.stringify(context)}</openducktor_workflow_context>`;
    expect(stripWorkflowEditorContext(unversioned)).toBe(unversioned);
    expect(stripWorkflowEditorContext("Plain text")).toBe("Plain text");
  });
});

describe("built-in role IDs", () => {
  test("a custom role cannot use the built-in prefix, a role snapshot can", () => {
    const role = { id: "builtin:workflow-designer", name: "Workflow designer", systemPrompt: "x" };
    expect(customAgentRoleSchema.safeParse(role).success).toBe(false);
    expect(workspaceSessionRoleSnapshotSchema.safeParse(role).success).toBe(true);
  });
});
