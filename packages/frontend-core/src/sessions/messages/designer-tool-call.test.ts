import { describe, expect, test } from "bun:test";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { readDesignerToolSummary, readDesignerToolWorkflowId } from "./designer-tool-call";

const call = (overrides: Partial<ToolMeta>): ToolMeta => ({
  kind: "tool",
  partId: "part-1",
  callId: "call-1",
  tool: "openducktor_workflows_odt_edit_workflow_states",
  toolType: "generic",
  status: "completed",
  ...overrides,
});

const editResult = {
  workflowId: "flow",
  added: [{ part: "states", id: "review" }],
  updated: [
    { part: "states", id: "build" },
    { part: "transitions", id: "submit" },
  ],
  renamed: [],
  removed: [],
  reordered: ["states"],
  problems: [
    { severity: "warning", path: ["states"], message: "A warning." },
    { severity: "error", path: ["states"], message: "An error." },
  ],
};

describe("Workflow designer tool cards", () => {
  test("sums up what a completed edit changed and the problems of the draft", () => {
    const meta = call({ input: { workflowId: "flow" }, output: JSON.stringify(editResult) });
    expect(readDesignerToolSummary("odt_edit_workflow_states", meta)).toBe(
      "flow · 1 added · 2 updated · new order · 1 error, 1 warning",
    );
  });

  test("names only the target while the call runs or when its output has another form", () => {
    const running = call({ status: "running", input: { workflowId: "flow" } });
    expect(readDesignerToolSummary("odt_edit_workflow_states", running)).toBe("flow");
    const text = call({ input: { workflowId: "flow" }, output: "Saved." });
    expect(readDesignerToolSummary("odt_edit_workflow_states", text)).toBe("flow");
  });

  test("sums up a publication and a created copy", () => {
    const published = call({
      tool: "openducktor_workflows_odt_publish_workflow",
      input: { workflowId: "flow" },
      output: JSON.stringify({ outcome: "published", version: 2, movedCount: 1 }),
    });
    expect(readDesignerToolSummary("odt_publish_workflow", published)).toBe(
      "flow · version 2 · 1 task moved",
    );
    const created = call({
      tool: "openducktor_workflows_odt_create_workflow",
      input: { from: "spec-plan-build", name: "Copy" },
      output: JSON.stringify({ workflowId: "copy", name: "Copy", problems: [] }),
    });
    expect(readDesignerToolSummary("odt_create_workflow", created)).toBe(
      "Copy · copy of spec-plan-build · no problems",
    );
    const running = call({
      tool: "openducktor_workflows_odt_create_workflow",
      input: { from: "spec-plan-build", name: "Copy" },
    });
    expect(readDesignerToolSummary("odt_create_workflow", running)).toBe("Copy");
    expect(readDesignerToolWorkflowId("odt_create_workflow", created)).toBe("copy");
  });

  test("opens no workflow for a deletion, a role, or a call that did not complete", () => {
    const deleted = call({ input: { workflowId: "flow" } });
    expect(readDesignerToolWorkflowId("odt_delete_workflow", deleted)).toBeNull();
    expect(readDesignerToolWorkflowId("odt_update_role", call({ input: { roleId: "qa" } }))).toBe(
      null,
    );
    const failed = call({ status: "error", input: { workflowId: "flow" } });
    expect(readDesignerToolWorkflowId("odt_edit_workflow_states", failed)).toBeNull();
    expect(readDesignerToolWorkflowId("odt_edit_workflow_states", deleted)).toBe("flow");
  });
});
