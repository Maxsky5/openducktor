import type { TaskCard } from "@openducktor/contracts";
import { emptyArtifactSummary } from "@openducktor/workflows/test-support";
import type { TaskWorkflowAssignment } from "../../../ports/task-workflow-port";
import { taskCardFixture } from "../../../test-support/task-card-fixture";

/** An open task of the built-in workflow, without artifacts. */
export const task = (
  overrides: Partial<TaskCard & TaskWorkflowAssignment> = {},
): TaskCard & TaskWorkflowAssignment => ({
  ...taskCardFixture({
    id: "task-1",
    title: "Task 1",
    status: "open",
    issueType: "task",
    artifactSummary: emptyArtifactSummary(),
    updatedAt: "2026-01-02T03:04:05Z",
    createdAt: "2026-01-01T03:04:05Z",
  }),
  ...overrides,
});
