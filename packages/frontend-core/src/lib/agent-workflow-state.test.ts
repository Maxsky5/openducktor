import { createTaskCardFixture } from "../test-support/shared-test-fixtures";
import { describe, expect, test } from "bun:test";
import type { WorkflowDefinition } from "@openducktor/contracts";
import {
  createTaskWorkflow,
  resolveWorkspaceBoard,
  specPlanBuildWorkflow,
  type ResolvedTaskCard as TaskCard,
  type TaskWorkflow,
} from "@openducktor/workflows";
import {
  createReviewTaskWorkflow,
  createWorkflowTaskCardFixture,
  reviewTaskDefinition,
  reviewTaskPromptTemplates,
  reviewTaskRoles,
} from "@openducktor/workflows/test-support";
import type { WorkflowStepLiveSession, WorkflowStepPresentation } from "../types/agent-workflow";
import { buildRoleWorkflowState, workflowStepRailState } from "./agent-workflow-state";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";

const rejectedTask = (status: TaskCard["status"]) => {
  const record = {
    id: "task-1",
    title: "Task 1",
    issueType: "feature" as const,
    status,
    artifactSummary: {
      spec: { present: true },
      plan: { present: true },
      qaReport: { present: true, verdict: "rejected" },
    },
    updatedAt: "2026-02-22T12:00:00.000Z",
    createdAt: "2026-02-22T12:00:00.000Z",
  };
  const { agentWorkflows, availableActions } = specPlanBuildWorkflow.project(record);
  return createTaskCardFixture({ ...record, agentWorkflows, availableActions });
};

describe("built-in workflow rail state", () => {
  test("marks Builder done and QA rejected while QA feedback waits for rework", () => {
    const task = rejectedTask("in_progress");
    expect(
      buildRoleWorkflowState({
        task,
        role: "build",
        workflow: task.agentWorkflows.build,
        liveSession: "none",
        hasSession: false,
        waitingOnBackground: false,
      }),
    ).toMatchObject({ tone: "done", completion: "done" });
    expect(
      buildRoleWorkflowState({
        task,
        role: "qa",
        workflow: task.agentWorkflows.qa,
        liveSession: "none",
        hasSession: false,
        waitingOnBackground: false,
      }),
    ).toMatchObject({ tone: "rejected", completion: "rejected" });
  });

  test("shows an active QA retry on a blocked task ahead of the saved rejection", () => {
    const task = rejectedTask("blocked");
    const qa = (liveSession: "running" | "idle") =>
      buildRoleWorkflowState({
        task,
        role: "qa",
        workflow: task.agentWorkflows.qa,
        liveSession,
        hasSession: false,
        waitingOnBackground: false,
      });
    expect(qa("running")).toMatchObject({ tone: "in_progress", completion: "in_progress" });
    expect(qa("idle")).toMatchObject({ tone: "rejected", completion: "rejected" });
  });

  test("asks for input on a blocked Builder that is not working", () => {
    const task = rejectedTask("blocked");
    const state = buildRoleWorkflowState({
      task,
      role: "build",
      workflow: task.agentWorkflows.build,
      liveSession: "stopped",
      hasSession: false,
      waitingOnBackground: false,
    });
    expect(state.tone).toBe("waiting_input");
    expect(workflowStepRailState({ state, hasSession: false })).toEqual({
      attentionVariant: "blocked_task",
      hint: "Task is blocked and waiting for user action",
    });
  });

  test("marks an available optional step without a task", () => {
    expect(
      buildRoleWorkflowState({
        task: null,
        role: "spec",
        workflow: { required: false, canSkip: true, available: true, completed: false },
        liveSession: "none",
        hasSession: false,
        waitingOnBackground: false,
      }),
    ).toEqual({
      tone: "optional",
      availability: "optional",
      completion: "not_started",
      liveSession: "none",
      waitingOnBackground: false,
    });
  });

  test("keeps an available step in progress after its session stops", () => {
    expect(
      buildRoleWorkflowState({
        task: null,
        role: "build",
        workflow: { required: true, canSkip: false, available: true, completed: false },
        liveSession: "stopped",
        hasSession: false,
        waitingOnBackground: false,
      }),
    ).toMatchObject({ tone: "in_progress", completion: "in_progress" });
  });

  test("marks a running step that waits on background tasks, and keeps it in progress", () => {
    const state = buildRoleWorkflowState({
      task: null,
      role: "build",
      workflow: { required: true, canSkip: false, available: true, completed: false },
      liveSession: "running",
      hasSession: true,
      waitingOnBackground: true,
    });
    expect(state).toMatchObject({
      tone: "in_progress",
      liveSession: "running",
      waitingOnBackground: true,
    });
    expect(workflowStepRailState({ state, hasSession: true }).hint).toBe(
      "Session is running and waiting on background tasks",
    );
    expect(
      buildRoleWorkflowState({
        task: null,
        role: "build",
        workflow: { required: true, canSkip: false, available: true, completed: false },
        liveSession: "idle",
        hasSession: true,
        waitingOnBackground: true,
      }).waitingOnBackground,
    ).toBe(false);
  });
});
/** The review test workflow after a change to its definition. */
const changedReviewWorkflow = (change: (definition: WorkflowDefinition) => void) => {
  const definition = reviewTaskDefinition();
  change(definition);
  return createTaskWorkflow(definition, reviewTaskPromptTemplates, reviewTaskRoles);
};

const reviewCard = (
  workflow: TaskWorkflow,
  status: string,
  artifacts: Record<string, string | null> = {},
) => {
  const artifactSummary = workflow.emptyArtifactSummary();
  for (const [code, verdict] of Object.entries(artifacts)) {
    const state = { ...artifactSummary[code], present: true };
    if (verdict !== null) state.verdict = verdict;
    artifactSummary[code] = state;
  }
  const board = resolveWorkspaceBoard([{ workflow, latest: true }]);
  return createWorkflowTaskCardFixture(workflow, board, {
    runnerId: TEST_RUNNER_ID,
    status,
    artifactSummary,
  });
};

const stateOf = (
  task: TaskCard,
  role: string,
  liveSession: WorkflowStepLiveSession,
  hasSession = false,
) => {
  const workflow = task.agentWorkflows[role];
  if (!workflow) throw new Error(`The task has no workflow state for role "${role}".`);
  return buildRoleWorkflowState({
    task,
    role,
    workflow,
    liveSession,
    hasSession,
    waitingOnBackground: false,
  });
};

describe("workflow rail state of any workflow", () => {
  const review = createReviewTaskWorkflow();

  test.each<[string, string, WorkflowStepLiveSession, WorkflowStepPresentation["completion"]]>([
    ["writing", "revise", "idle", "rejected"],
    ["writing", "revise", "running", "rejected"],
    ["reviewing", "revise", "stopped", "rejected"],
    ["reviewing", "revise", "running", "in_progress"],
    ["reviewing", "accept", "idle", "done"],
  ])(
    "shows the step of a failing review as rejected until a new review runs: %s, %s, %s session",
    (status, verdict, liveSession, completion) => {
      const task = reviewCard(review, status, { draft: null, review: verdict });
      expect(stateOf(task, "editor", liveSession).completion).toBe(completion);
    },
  );

  test("shows each step of a failing review as rejected", () => {
    const definition = reviewTaskDefinition();
    const edit = definition.steps.find(({ id }) => id === "edit");
    const editor = reviewTaskRoles.find(({ id }) => id === "editor");
    if (edit?.kind !== "agent" || !editor) throw new Error("The review workflow has no edit step.");
    definition.artifacts.push({ ...structuredClone(definition.artifacts[1]!), id: "proof" });
    definition.roles.push({ id: "proofreader", writes: ["proof"] });
    definition.steps.push({
      ...structuredClone(edit),
      id: "proofread",
      roleId: "proofreader",
      outputs: ["proof"],
      launchActions: [{ ...structuredClone(edit.launchActions[0]!), id: "proofread_review" }],
    });
    const workflow = createTaskWorkflow(definition, reviewTaskPromptTemplates, [
      ...reviewTaskRoles,
      { ...editor, id: "proofreader", label: "Proofreader" },
    ]);
    const task = reviewCard(workflow, "writing", {
      draft: null,
      review: "revise",
      proof: "revise",
    });

    expect(stateOf(task, "editor", "idle").completion).toBe("rejected");
    expect(stateOf(task, "proofreader", "idle").completion).toBe("rejected");
  });

  test("shows the step that a rejected review checked as done until it completes again", () => {
    const workflow = changedReviewWorkflow((definition) => {
      const write = definition.steps.find(({ id }) => id === "write");
      if (write) write.completedWhen = { stateIn: ["reviewing", "approval", "closed"] };
    });
    expect(
      stateOf(reviewCard(workflow, "writing", { review: "revise" }), "writer", "idle"),
    ).toMatchObject({
      completion: "done",
    });
    expect(stateOf(reviewCard(workflow, "writing"), "writer", "idle").completion).toBe(
      "in_progress",
    );
  });

  test("asks for input in blocked on the first step that can run when the state names no role", () => {
    const workflow = changedReviewWorkflow((definition) => {
      definition.states.push({ id: "blocked", label: "Blocked" });
      const write = definition.steps.find(({ id }) => id === "write");
      if (write) write.availableWhen = { stateIn: ["writing", "blocked"] };
    });
    const task = reviewCard(workflow, "blocked");
    expect(stateOf(task, "writer", "idle").tone).toBe("waiting_input");
    expect(stateOf(task, "editor", "idle").tone).not.toBe("waiting_input");
  });
});

describe("built-in workflow rail state after a QA rejection", () => {
  test("shows only the Builder as done, not Spec and Planner that never ran", () => {
    const record = {
      id: "task-1",
      title: "Task 1",
      issueType: "feature" as const,
      status: "in_progress",
      artifactSummary: {
        spec: { present: false },
        plan: { present: false },
        qaReport: { present: true, verdict: "rejected" },
      },
      updatedAt: "2026-02-22T12:00:00.000Z",
      createdAt: "2026-02-22T12:00:00.000Z",
    };
    const { agentWorkflows, availableActions } = specPlanBuildWorkflow.project(record);
    const task = createTaskCardFixture({ ...record, agentWorkflows, availableActions });
    expect(stateOf(task, "spec", "none").completion).toBe("not_started");
    expect(stateOf(task, "planner", "none").completion).toBe("not_started");
    expect(stateOf(task, "build", "none").completion).toBe("done");
  });

  test("shows a role of a closed task as done only when it ran", () => {
    const record = {
      id: "task-1",
      title: "Task 1",
      issueType: "feature" as const,
      status: "closed",
      artifactSummary: {
        spec: { present: true },
        plan: { present: false },
        qaReport: { present: false },
      },
      updatedAt: "2026-02-22T12:00:00.000Z",
      createdAt: "2026-02-22T12:00:00.000Z",
    };
    const { agentWorkflows, availableActions } = specPlanBuildWorkflow.project(record);
    const task = createTaskCardFixture({ ...record, agentWorkflows, availableActions });
    expect(stateOf(task, "build", "none")).toMatchObject({
      completion: "not_started",
      tone: "blocked",
    });
    expect(stateOf(task, "build", "none", true)).toMatchObject({
      completion: "done",
      tone: "done",
    });
    expect(stateOf(task, "spec", "none").completion).toBe("done");
  });

  test("keeps a running Builder of a blocked task in progress", () => {
    const task = rejectedTask("blocked");
    expect(stateOf(task, "build", "running").tone).toBe("in_progress");
  });
});
