import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { resolveWorkspaceBoard, type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import {
  createReviewTaskWorkflow,
  createWorkflowTaskCardFixture,
} from "@openducktor/workflows/test-support";
import { describe, expect, test } from "bun:test";
import type { AgentSessionRecord } from "@openducktor/contracts";
import { createTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import type { KanbanTaskSession } from "@openducktor/frontend-core/tasks/board/kanban-task-activity";
import { CLOSE_TASK_ACTION } from "@openducktor/frontend-core/tasks/workflow/core-task-actions";
import { buildTaskCardModel } from "./task-card-model";

const task = (overrides: Partial<TaskCard>): TaskCard =>
  createTaskCardFixture({ id: "TASK-1", title: "Add export", ...overrides });

const session = (
  role: KanbanTaskSession["role"],
  activityState: KanbanTaskSession["activityState"],
  waitingOnBackground = false,
): KanbanTaskSession => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId: `${role}-session`,
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktrees/task-1",
  role,
  startedAt: "2026-10-01T10:00:00.000Z",
  activityState,
  waitingOnBackground,
});

describe("buildTaskCardModel", () => {
  test("picks the desktop primary action and puts the other valid actions in the menu", () => {
    const model = buildTaskCardModel({
      task: task({
        status: "human_review",
        availableActions: ["human_approve", "human_request_changes", "reset_implementation"],
      }),
      taskSessions: [],
      historicalSessions: [],
      activeSessionRole: undefined,
      taskActivityState: "idle",
    });
    expect(model.primary?.action).toEqual({ kind: "workflow", action: "human_approve" });
    expect(model.primary?.label).toBe("Approve Task");
    expect(model.primary?.appearance).toBe("filled");
    expect(model.primary?.icon).toBe("circle-check-big");
    expect(model.menu.map((item) => item.title)).toEqual([
      "Request Changes",
      "Reset Implementation",
    ]);
    expect(model.menu.find((item) => item.id === "reset_implementation")?.destructive).toBe(true);
    expect(model.menu.find((item) => item.id === "reset_implementation")?.icon).toBe("rotate-ccw");
    expect(model.liveSession).toBeNull();
  });

  test("an Open action without a session waits only for the session list", () => {
    const primaryWith = (historicalSessions: AgentSessionRecord[] | undefined) =>
      buildTaskCardModel({
        task: task({ status: "in_progress", availableActions: ["open_builder"] }),
        taskSessions: [],
        historicalSessions,
        activeSessionRole: undefined,
        taskActivityState: "idle",
      }).primary;
    expect(primaryWith(undefined)).toMatchObject({ label: "Open Builder", disabled: true });
    expect(primaryWith([])).toMatchObject({ label: "Open Builder", disabled: false });
  });

  test("shows only actions that the host lists", () => {
    const model = buildTaskCardModel({
      task: task({ status: "ready_for_dev", availableActions: [] }),
      taskSessions: [],
      historicalSessions: [],
      activeSessionRole: undefined,
      taskActivityState: "idle",
    });
    expect(model.primary).toBeNull();
    expect(model.menu).toEqual([]);
  });

  test("proposes Close Task and announces the failure when the pull request sync could not close it", () => {
    const reason = "Pull request merged, but the task did not close. Archive the chat first.";
    const model = buildTaskCardModel({
      task: task({ status: "human_review", availableActions: ["human_approve"] }),
      taskSessions: [],
      historicalSessions: [],
      activeSessionRole: undefined,
      taskActivityState: "idle",
      autoCloseFailure: reason,
    });
    expect(model.primary?.action).toEqual({ kind: "core", action: CLOSE_TASK_ACTION });
    expect(model.primary).toMatchObject({ label: "Close Task", icon: "circle-check-big" });
    expect(model.menu.map((item) => item.id)).toEqual(["human_approve"]);
    expect(model.accessibilityLabel).toContain("Automatic close failed");
    expect(model.accessibilityLabel).not.toContain(reason);
  });

  test("names the running session on the primary control", () => {
    const waitingBuilder = session("build", "waiting_input");
    const model = buildTaskCardModel({
      task: task({ status: "in_progress", availableActions: ["build_start", "open_builder"] }),
      taskSessions: [waitingBuilder],
      historicalSessions: [],
      activeSessionRole: "build",
      taskActivityState: "waiting_input",
    });
    expect(model.primary?.action).toEqual({
      kind: "session",
      role: "build",
      options: { session: waitingBuilder },
    });
    expect(model.menu).toEqual([]);
    expect(model.primary?.activeSession).toEqual({
      roleLabel: "Builder",
      statusLabel: "Waiting input",
      state: "waiting_input",
      mark: "play-circle",
    });
    expect(model.primary?.appearance).toBe("waiting");
    expect(model.liveSession).toEqual({
      iconHint: "building",
      role: "build",
      label: "Builder needs input",
      state: "waiting_input",
    });
    expect(model.accessibilityLabel).toContain("Builder needs input");
    expect(model.sessionOptionsByRole.build?.session.externalSessionId).toBe("build-session");
  });

  test("shows a running session in sky and names it in the status strip", () => {
    const model = buildTaskCardModel({
      task: task({ status: "in_progress", availableActions: ["build_start", "open_builder"] }),
      taskSessions: [session("build", "running")],
      historicalSessions: [],
      activeSessionRole: "build",
      taskActivityState: "active",
    });
    expect(model.primary?.label).toBe("Open Builder");
    expect(model.primary?.appearance).toBe("running");
    expect(model.liveSession).toEqual({
      iconHint: "building",
      role: "build",
      label: "Builder running",
      state: "running",
    });
  });

  test("shows a running session that waits on background tasks in a calm violet", () => {
    const model = buildTaskCardModel({
      task: task({ status: "in_progress", availableActions: ["build_start", "open_builder"] }),
      taskSessions: [session("build", "running", true)],
      historicalSessions: [],
      activeSessionRole: "build",
      taskActivityState: "active",
    });
    expect(model.primary?.appearance).toBe("background");
    expect(model.primary?.activeSession).toEqual({
      roleLabel: "Builder",
      statusLabel: "Running",
      state: "background",
      mark: "hourglass",
    });
    expect(model.liveSession).toMatchObject({
      label: "Builder running and waiting on background tasks",
      state: "background",
    });
    expect(model.frame).toBe("background");
  });

  test("frames the card as running while another session of the task works on a reply", () => {
    const model = buildTaskCardModel({
      task: task({ status: "in_progress", availableActions: ["build_start", "open_builder"] }),
      taskSessions: [session("build", "running", true), session("qa", "running")],
      historicalSessions: [],
      activeSessionRole: "build",
      taskActivityState: "active",
    });
    expect(model.liveSession?.state).toBe("background");
    expect(model.frame).toBe("running");
  });

  test("outlines a start that is not the next workflow step", () => {
    const model = buildTaskCardModel({
      task: task({ status: "open", availableActions: ["set_spec"] }),
      taskSessions: [],
      historicalSessions: [],
      activeSessionRole: undefined,
      taskActivityState: "idle",
    });
    expect(model.primary?.label).toBe("Start Spec");
    expect(model.primary?.appearance).toBe("outline");
    expect(model.primary?.icon).toBe("file-pen");
  });

  test("adds shortcuts to earlier sessions of other roles", () => {
    const spec: AgentSessionRecord = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "spec-1",
      role: "spec",
      startedAt: "2026-10-01T09:00:00.000Z",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/task-1",
      selectedModel: null,
    };
    const model = buildTaskCardModel({
      task: task({ status: "ready_for_dev", availableActions: ["build_start"] }),
      taskSessions: [],
      historicalSessions: [spec],
      activeSessionRole: undefined,
      taskActivityState: "idle",
    });
    expect(model.primary?.label).toBe("Start Builder");
    expect(model.shortcuts.map((shortcut) => shortcut.label)).toEqual(["Spec"]);
  });

  test("shows no actions on a closed task and counts hidden labels", () => {
    const model = buildTaskCardModel({
      task: task({
        status: "closed",
        availableActions: ["open_builder"],
        labels: ["api", "ui", "docs", "mobile", "perf"],
      }),
      taskSessions: [],
      historicalSessions: [],
      activeSessionRole: undefined,
      taskActivityState: "idle",
    });
    expect(model.primary).toBeNull();
    expect(model.menu).toEqual([]);
    expect(model.visibleLabels).toEqual(["api", "ui"]);
    expect(model.hiddenLabels).toEqual(["docs", "mobile", "perf"]);
  });

  test("shows an active session as the primary control in a workflow without Open view actions", () => {
    const workflow = createReviewTaskWorkflow();
    const board = resolveWorkspaceBoard([{ workflow, latest: true }]);
    const openTask = createWorkflowTaskCardFixture(workflow, board, {
      id: "TASK-10",
      runnerId: TEST_RUNNER_ID,
      status: "open",
    });
    const writingTask = createWorkflowTaskCardFixture(workflow, board, {
      id: "TASK-10",
      runnerId: TEST_RUNNER_ID,
      status: "writing",
    });
    const runningWriter = session("writer", "running");
    const openModel = buildTaskCardModel({
      task: openTask,
      taskSessions: [runningWriter],
      historicalSessions: [],
      activeSessionRole: "writer",
      taskActivityState: "active",
    });

    expect(openModel.primary).toEqual({
      action: { kind: "session", role: "writer", options: { session: runningWriter } },
      label: "Open Writer",
      icon: "square-arrow-out-up-right",
      appearance: "running",
      command: false,
      disabled: false,
      activeSession: {
        roleLabel: "Writer",
        statusLabel: "Running",
        state: "running",
        mark: "play-circle",
      },
    });
    expect(openModel.menu).toEqual([]);
    expect(openModel.shortcuts).toEqual([]);

    const editorHistory: AgentSessionRecord = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "editor-1",
      role: "editor",
      startedAt: "2026-10-01T09:00:00.000Z",
      runtimeKind: "opencode",
      workingDirectory: "/repo/worktrees/task-10",
      selectedModel: null,
    };
    const waitingWriter = session("writer", "waiting_input");
    const writingModel = buildTaskCardModel({
      task: writingTask,
      taskSessions: [waitingWriter],
      historicalSessions: [editorHistory],
      activeSessionRole: "writer",
      taskActivityState: "waiting_input",
    });

    expect(writingModel.primary?.action).toEqual({
      kind: "session",
      role: "writer",
      options: { session: waitingWriter },
    });
    expect(writingModel.primary?.appearance).toBe("waiting");
    expect(writingModel.primary?.activeSession?.statusLabel).toBe("Waiting input");
    expect(writingModel.menu.map((item) => item.id)).toEqual(["drop_review"]);
    expect(writingModel.shortcuts.map((shortcut) => shortcut.role)).toEqual(["editor"]);
  });
});
