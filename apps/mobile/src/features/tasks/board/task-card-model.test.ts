import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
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

  test("proposes Close Task and reads the reason when the pull request sync could not close it", () => {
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
    expect(model.accessibilityLabel).toContain(reason);
  });

  test("names the running session on the primary control", () => {
    const model = buildTaskCardModel({
      task: task({ status: "in_progress", availableActions: ["build_start", "open_builder"] }),
      taskSessions: [session("build", "waiting_input")],
      historicalSessions: [],
      activeSessionRole: "build",
      taskActivityState: "waiting_input",
    });
    expect(model.primary?.action).toEqual({ kind: "workflow", action: "open_builder" });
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
});
