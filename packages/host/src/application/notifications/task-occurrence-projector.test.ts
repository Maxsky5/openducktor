import { specPlanBuildReference } from "@openducktor/workflows/test-support";
import { describe, expect, test } from "bun:test";
import { builtinTaskWorkflows, reviewTaskWorkflows } from "../../test-support/task-workflows";
import type { ExternalTaskSyncEvent } from "@openducktor/contracts";
import { createTaskOccurrenceProjector } from "./task-occurrence-projector";

const createProjector = (taskWorkflows = builtinTaskWorkflows) =>
  createTaskOccurrenceProjector({ taskWorkflows, repositoryLabel: "Repo" });

const statusChange = (
  previousStatus: string,
  status: string,
  workflow = specPlanBuildReference(),
) => ({ previousStatus, task: { workflow, id: "task-1", title: "Task", status } });

const event = (
  eventId: string,
  status: string,
  previousStatus: string = "open",
  workflow = specPlanBuildReference(),
): Extract<ExternalTaskSyncEvent, { kind: "tasks_updated" }> => ({
  eventId,
  kind: "tasks_updated",
  workspaceId: "repo",
  boardChanges: null,
  taskIds: ["task-1"],
  removedTaskIds: [],
  statusChanges: [statusChange(previousStatus, status, workflow)],
  taskSnapshots: [{ workflow, id: "task-1", title: "Task", status }],
  emittedAt: "2026-08-31T10:00:00.000Z",
});

describe("task occurrence projector", () => {
  test.each([
    ["blocked", "build"],
    ["blocked", "qa"],
  ] as const)("routes Human Review from %s to its source role %s", (previousStatus, sourceRole) => {
    const projector = createProjector();
    const update = event("review", "human_review", previousStatus);
    update.statusChanges[0]!.sourceRole = sourceRole;
    expect(projector.projectChange(update).occurrences).toMatchObject([
      {
        role: sourceRole,
        navigationTarget: {
          type: "agent_studio_task",
          taskId: "task-1",
          preferredRole: sourceRole,
        },
      },
    ]);
  });
  test.each([
    ["spec_ready", "workflow.spec_ready", "spec"],
    ["ready_for_dev", "workflow.ready_for_dev", "planner"],
    ["in_progress", "workflow.in_progress", "build"],
    ["blocked", "workflow.blocked", "build"],
    ["ai_review", "workflow.ai_review", "build"],
    ["human_review", "workflow.human_review", "qa"],
  ] as const)("projects a live transition to %s", (status, kind, preferredRole) => {
    const projector = createProjector();

    expect(projector.projectChange(event(`event-${status}`, status)).occurrences).toMatchObject([
      {
        kind,
        occurrenceId: `${kind}:repo:task-1:event-${status}:0`,
        navigationTarget: {
          type: "agent_studio_task",
          workspaceId: "repo",
          taskId: "task-1",
          preferredRole,
        },
      },
    ]);
  });

  test("routes Closed to the exact Kanban details sheet", () => {
    const projector = createProjector();

    expect(projector.projectChange(event("event-closed", "closed")).occurrences).toMatchObject([
      {
        kind: "workflow.closed",
        navigationTarget: { type: "kanban_task", workspaceId: "repo", taskId: "task-1" },
      },
    ]);
  });

  test("does not notify for unchanged status or Open", () => {
    const projector = createProjector();
    expect(projector.projectChange(event("event-same", "blocked", "blocked")).occurrences).toEqual(
      [],
    );
    expect(projector.projectChange(event("event-open", "open")).occurrences).toEqual([]);
  });
});

test("keeps repeated destinations within one mutation distinct and suppresses replay", () => {
  const projector = createProjector();
  const update = event("multi-change", "blocked");
  update.statusChanges = [
    statusChange("in_progress", "blocked"),
    statusChange("blocked", "in_progress"),
    statusChange("in_progress", "blocked"),
  ];
  const { accepted, occurrences } = projector.projectChange(update);
  expect(accepted).toBe(true);
  expect(occurrences.map((entry) => entry.kind)).toEqual([
    "workflow.blocked",
    "workflow.in_progress",
    "workflow.blocked",
  ]);
  expect(new Set(occurrences.map((entry) => entry.occurrenceId)).size).toBe(3);
  expect(projector.projectChange(update)).toEqual({ accepted: false, occurrences: [] });
});

test("accepts a silent event once so callers can skip its repeated ownership work", () => {
  const projector = createProjector();
  const update = { ...event("metadata", "spec_ready"), statusChanges: [] };
  expect(projector.projectChange(update)).toEqual({ accepted: true, occurrences: [] });
  expect(projector.projectChange(update)).toEqual({ accepted: false, occurrences: [] });
});

test("projects the state notifications of a custom workflow", () => {
  const projector = createProjector(reviewTaskWorkflows);

  expect(
    projector.projectChange(event("review", "reviewing", "writing", { id: "review", revision: 1 }))
      .occurrences,
  ).toMatchObject([
    {
      kind: "workflow.reviewing",
      role: "editor",
      status: "Task moved to Reviewing.",
      navigationTarget: { type: "agent_studio_task", taskId: "task-1", preferredRole: "editor" },
    },
  ]);
  expect(
    projector.projectChange(event("publish", "closed", "approval", { id: "review", revision: 1 }))
      .occurrences,
  ).toMatchObject([
    { kind: "workflow.published", navigationTarget: { type: "kanban_task", taskId: "task-1" } },
  ]);
  expect(
    projector.projectChange(
      event("start-writing", "writing", "open", { id: "review", revision: 1 }),
    ).occurrences,
  ).toEqual([]);
});
