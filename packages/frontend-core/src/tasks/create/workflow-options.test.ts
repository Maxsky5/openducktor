import { specPlanBuildWorkflow, type CatalogWorkflow } from "@openducktor/workflows";
import { createReviewTaskWorkflow } from "@openducktor/workflows/test-support";
import { describe, expect, test } from "bun:test";
import { workflowOptions } from "./workflow-options";

describe("workflowOptions", () => {
  test("marks the default and repository workflows and shows the path of a new task", () => {
    const review = createReviewTaskWorkflow();
    const repository = {
      ...specPlanBuildWorkflow,
      origin: { kind: "repository", workspaceId: "alpha", authoredWorkflowId: "flow" },
    } satisfies CatalogWorkflow;
    const options = workflowOptions({
      workflows: [repository, review],
      defaultWorkflowId: repository.reference.id,
      issueType: "bug",
    });

    expect(
      options.map(({ workflow, isDefault, isRepository }) => ({
        id: workflow.reference.id,
        label: workflow.definition.label,
        isDefault,
        isRepository,
      })),
    ).toEqual([
      {
        id: specPlanBuildWorkflow.reference.id,
        label: specPlanBuildWorkflow.definition.label,
        isDefault: true,
        isRepository: true,
      },
      {
        id: review.reference.id,
        label: review.definition.label,
        isDefault: false,
        isRepository: false,
      },
    ]);
    expect(options[0]?.track.text).toBe(
      "Backlog, then Spec (optional), then Planner (optional), then Builder, then QA, then You approve, then Done",
    );
    expect(options[1]?.track.text).toBe(
      "Backlog, then Writer, then Editor, then You approve, then Done",
    );
    expect(options[0]?.track.stations.map(({ kind }) => kind)).toEqual([
      "column",
      "agent",
      "agent",
      "agent",
      "agent",
      "approval",
      "end",
    ]);
  });
});
