import { describe, expect, test } from "bun:test";
import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
} from "@openducktor/contracts";
import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE,
  resolveBuiltinWorkspaceSessionRole,
} from "./builtin-workspace-roles";

describe("built-in workspace session roles", () => {
  test("resolves only the reserved Workflow designer ID", () => {
    expect(resolveBuiltinWorkspaceSessionRole(BUILTIN_WORKFLOW_DESIGNER_ROLE_ID)).toBe(
      BUILTIN_WORKFLOW_DESIGNER_ROLE,
    );
    for (const id of [null, undefined, "", "workflow-designer", "builtin:other", "role-1"])
      expect(resolveBuiltinWorkspaceSessionRole(id)).toBeNull();
  });

  test("the Workflow designer prompt keeps the rules that the evaluated sessions depend on", () => {
    const prompt = BUILTIN_WORKFLOW_DESIGNER_ROLE.systemPrompt;
    expect(prompt).toContain(`\`${ODT_WORKFLOWS_MCP_SERVER_NAME}\``);
    expect(prompt).toContain('<openducktor_workflow_context version="1">');
    expect(prompt).toContain("read-only: copy it first");
    expect(prompt).toContain("use one `session` button to move a task and start its agent");
    expect(prompt).toContain("Write the full instructions of a new role when you create it");
    const workSteps = prompt.slice(prompt.indexOf("# How to work"));
    // The agents of a workflow follow its prompts, so a structural change must update them.
    expect(workSteps).toContain("`workflow.rules`");
    expect(workSteps).toContain("odt_simulate_workflow_task");
    expect(workSteps).toContain("Publishing, deleting, availability, and shared role changes");
    expect(workSteps).toContain("odt_compare_workflow_draft");
  });

  test("the Workflow designer prompt stays short, since every turn sends it", () => {
    expect(BUILTIN_WORKFLOW_DESIGNER_ROLE.systemPrompt.length).toBeLessThan(4500);
  });
});
