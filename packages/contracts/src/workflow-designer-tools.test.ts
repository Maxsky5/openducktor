import { describe, expect, test } from "bun:test";
import {
  isOdtWorkflowDesignerToolName,
  ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES,
  ODT_WORKFLOW_DESIGNER_TOOLS as tools,
} from "./workflow-designer-tools";

describe("workflow designer tools", () => {
  test("ask the user before the approval tools", () => {
    expect(ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES).toEqual([
      "odt_publish_workflow",
      "odt_delete_workflow",
      "odt_set_workflow_availability",
      "odt_update_role",
      "odt_delete_role",
    ]);
  });

  test("know only their own names, not task tools or object keys", () => {
    expect(isOdtWorkflowDesignerToolName("odt_read_role")).toBe(true);
    expect(isOdtWorkflowDesignerToolName("odt_read_task")).toBe(false);
    expect(isOdtWorkflowDesignerToolName("toString")).toBe(false);
  });
});

describe("workflow designer tool inputs", () => {
  test.each([
    [{ workflowId: "bug-fix" }, false],
    [{ workflowId: "bug-fix", makeDefault: false }, false],
    [{ workflowId: "bug-fix", makeDefault: true }, true],
    [{ workflowId: "bug-fix", availability: { mode: "all" } }, true],
    [
      {
        workflowId: "bug-fix",
        availability: { mode: "only", workspaceIds: ["repo-a"] },
        makeDefault: true,
      },
      true,
    ],
  ])("odt_set_workflow_availability needs availability or makeDefault: %j", (input, valid) => {
    expect(tools.odt_set_workflow_availability.input.safeParse(input).success).toBe(valid);
  });

  test.each([
    [{}, false],
    [{ name: "  " }, false],
    [{ name: "Bug fix" }, true],
    [{ from: "builtin-spec-plan-build" }, true],
    [{ from: "bug-fix", name: "Bug fix copy" }, true],
    [{ name: "Bug fix", states: [] }, false],
  ])("odt_create_workflow needs a name or a source workflow: %j", (input, valid) => {
    expect(tools.odt_create_workflow.input.safeParse(input).success).toBe(valid);
  });

  test.each([
    [{ roleId: "reviewer" }, false],
    [{ roleId: "reviewer", id: "auditor", label: "Auditor" }, false],
    [{ roleId: "reviewer", label: "Auditor" }, true],
    [{ roleId: "reviewer", icon: null, defaultPanel: null }, true],
    [{ roleId: "reviewer", icon: "not-an-icon" }, false],
  ])("odt_update_role changes a subset of fields without a rename: %j", (input, valid) => {
    expect(tools.odt_update_role.input.safeParse(input).success).toBe(valid);
  });

  test("odt_simulate_workflow_task takes the task inputs of a simulation", () => {
    const input = {
      workflowId: "bug-fix",
      issueType: "bug",
      inputs: [
        { kind: "button", actionId: "start" },
        { kind: "agent_event", eventId: "finish", roleId: "build", note: "Done." },
        { kind: "artifact_save", artifactId: "qa_report", verdict: "approved" },
      ],
    };
    expect(tools.odt_simulate_workflow_task.input.safeParse(input).success).toBe(true);
    expect(
      tools.odt_simulate_workflow_task.input.safeParse({
        ...input,
        inputs: [{ kind: "button", eventId: "start" }],
      }).success,
    ).toBe(false);
    expect(
      tools.odt_simulate_workflow_task.input.safeParse({ ...input, issueType: "epic" }).success,
    ).toBe(false);
  });
});
