import { describe, expect, test } from "bun:test";
import {
  editWorkflowStatesInputSchema,
  editWorkflowStepsInputSchema,
} from "./workflow-designer-edit-tool-schemas";

describe("workflow designer edit tool schemas", () => {
  test("reject unknown fields at every level", () => {
    expect(
      editWorkflowStatesInputSchema.safeParse({ workflowId: "flow", workspaceId: "w" }).success,
    ).toBe(false);
    expect(
      editWorkflowStatesInputSchema.safeParse({
        workflowId: "flow",
        update: [{ id: "review", layout: { x: 1, y: 2 } }],
      }).success,
    ).toBe(false);
  });

  test("take document field shapes, with null to remove an optional field", () => {
    expect(
      editWorkflowStatesInputSchema.safeParse({
        workflowId: "flow",
        update: [{ id: "review", tone: null, notification: { kind: "workflow.review" } }],
      }).success,
    ).toBe(true);
    expect(
      editWorkflowStatesInputSchema.safeParse({
        workflowId: "flow",
        update: [{ id: "review", tone: "purple" }],
      }).success,
    ).toBe(false);
    expect(
      editWorkflowStepsInputSchema.safeParse({
        workflowId: "flow",
        launchActions: { update: [{ id: "start", template: { kind: "kickoff", id: "start" } }] },
      }).success,
    ).toBe(false);
  });
});
