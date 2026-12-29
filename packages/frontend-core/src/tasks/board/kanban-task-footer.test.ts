import type { AgentSessionRecord } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { createTaskCardFixture } from "../../test-support/shared-test-fixtures";
import { describe, expect, test } from "bun:test";
import { createTaskWorkflow, resolveWorkspaceBoard } from "@openducktor/workflows";
import {
  createReviewTaskWorkflow,
  createWorkflowTaskCardFixture,
  reviewTaskDefinition,
  reviewTaskPromptTemplates,
  reviewTaskRoles,
} from "@openducktor/workflows/test-support";
import { CLOSE_TASK_ACTION } from "../workflow/core-task-actions";
import type { KanbanTaskSession } from "./kanban-task-activity";
import { getCardLayout, getTaskFooter, kanbanCardSessionTone } from "./kanban-task-footer";
import { agentSessionRecordFixture } from "../../test-support/agent-session-record-fixture";

const session = (
  externalSessionId: string,
  overrides: Partial<KanbanTaskSession> = {},
): KanbanTaskSession => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: "claude",
  workingDirectory: "/repo/worktrees/build",
  role: "build",
  activityState: "running",
  statusUnavailableReason: null,
  waitingOnBackground: false,
  ...overrides,
});

const historical = (externalSessionId: string, role: string) =>
  agentSessionRecordFixture(externalSessionId, {
    role,
    runtimeKind: "claude",
    workingDirectory: `/repo/worktrees/${role}`,
  });

const createReviewWorkflow = (extraViews: Array<{ id: string; label: string; stepId: string }>) => {
  if (extraViews.length === 0) return createReviewTaskWorkflow();
  const definition = reviewTaskDefinition();
  for (const view of extraViews) {
    definition.actions.push({
      id: view.id,
      label: view.label,
      kind: "view",
      stepId: view.stepId,
      availableWhen: false,
    });
  }
  return createTaskWorkflow(definition, reviewTaskPromptTemplates, reviewTaskRoles);
};

const reviewWorkflowTask = (
  status: "open" | "writing" | "closed",
  extraViews: Array<{ id: string; label: string; stepId: string }> = [],
) => {
  const workflow = createReviewWorkflow(extraViews);
  const board = resolveWorkspaceBoard([{ workflow, latest: true }]);
  return createWorkflowTaskCardFixture(workflow, board, {
    id: "TASK-10",
    runnerId: TEST_RUNNER_ID,
    status,
  });
};

describe("kanbanCardSessionTone", () => {
  test("has no tone without an active session", () => {
    expect(kanbanCardSessionTone("idle", [session("a", { activityState: "idle" })])).toBeNull();
    expect(
      kanbanCardSessionTone("idle", [session("a", { statusUnavailableReason: "Stream lost" })]),
    ).toBeNull();
  });

  test("shows Background only when every active session waits on background tasks", () => {
    const waiting = session("a", { waitingOnBackground: true });
    expect(kanbanCardSessionTone("active", [waiting])).toBe("background");
    expect(kanbanCardSessionTone("active", [waiting, session("b")])).toBe("running");
  });

  test("keeps the input cue of a task that waits for input", () => {
    expect(
      kanbanCardSessionTone("waiting_input", [session("a", { activityState: "waiting_input" })]),
    ).toBe("waiting_input");
  });
});

describe("getTaskFooter without Open view actions", () => {
  test("leads with the active session and omits its shortcut when no other action is available", () => {
    const runningWriter = session("writer-1", { role: "writer" });
    const footer = getTaskFooter({
      task: reviewWorkflowTask("open"),
      taskSessions: [runningWriter],
      historicalSessions: [],
      hasActiveSession: true,
      activeSessionRole: "writer",
      taskActivityState: "active",
    });

    expect(footer.leadingActiveSession).toBe(runningWriter);
    expect(footer.actions.primaryAction).toBeNull();
    expect(footer.actions.secondaryActions).toEqual([]);
    expect(footer.shortcuts).toEqual([]);
  });

  test("an Open action without a session waits only for the session list", () => {
    const disabledWith = (historicalSessions: AgentSessionRecord[] | undefined) =>
      getTaskFooter({
        task: createTaskCardFixture({
          status: "in_progress",
          availableActions: ["open_builder", "reset_implementation"],
        }),
        taskSessions: [],
        historicalSessions,
        hasActiveSession: false,
        taskActivityState: "idle",
      }).disabledActions;
    expect(disabledWith(undefined)).toEqual(["open_builder"]);
    expect(disabledWith([])).toEqual([]);
  });

  test("moves non-session actions to secondaryActions and keeps other role shortcuts", () => {
    const runningWriter = session("writer-1", { role: "writer" });
    const editorHistory = historical("editor-1", "editor");
    const footer = getTaskFooter({
      task: reviewWorkflowTask("writing"),
      taskSessions: [runningWriter],
      historicalSessions: [editorHistory],
      hasActiveSession: true,
      activeSessionRole: "writer",
      taskActivityState: "active",
    });

    expect(footer.leadingActiveSession).toBe(runningWriter);
    expect(footer.actions.primaryAction).toBeNull();
    expect(footer.actions.secondaryActions).toEqual(["drop_review"]);
    expect(footer.shortcuts.map((shortcut) => shortcut.role)).toEqual(["editor"]);
  });

  test("deduplicates declared view actions for both active and shortcut roles", () => {
    const runningWriter = session("writer-1", { role: "writer" });
    const editorHistory = historical("editor-1", "editor");
    const footer = getTaskFooter({
      task: reviewWorkflowTask("writing", [
        { id: "open_writer", label: "Open Writer", stepId: "write" },
        { id: "open_editor", label: "Open Editor", stepId: "edit" },
      ]),
      taskSessions: [runningWriter],
      historicalSessions: [editorHistory],
      hasActiveSession: true,
      activeSessionRole: "writer",
      taskActivityState: "active",
    });

    expect(footer.leadingActiveSession).toBe(runningWriter);
    expect(footer.actions.primaryAction).toBeNull();
    expect(footer.actions.secondaryActions).toEqual(["drop_review"]);
    expect(footer.shortcuts.map((shortcut) => shortcut.role)).toEqual(["editor"]);
  });

  test("keeps Close Task leading on a merged branch and hides session controls when closed", () => {
    const runningWriter = session("writer-1", { role: "writer" });
    const mergedFooter = getTaskFooter({
      task: reviewWorkflowTask("writing"),
      taskSessions: [runningWriter],
      historicalSessions: [],
      hasActiveSession: true,
      activeSessionRole: "writer",
      taskActivityState: "active",
      mergedTarget: "origin/main",
    });

    expect(mergedFooter.leadingCoreAction).toBe(CLOSE_TASK_ACTION);
    expect(mergedFooter.leadingActiveSession).toBeNull();
    expect(mergedFooter.actions.primaryAction).toBeNull();
    expect(mergedFooter.actions.secondaryActions).toEqual(["drop_review"]);
    expect(mergedFooter.shortcuts.map((shortcut) => shortcut.role)).toEqual(["writer"]);

    const closedFooter = getTaskFooter({
      task: reviewWorkflowTask("closed"),
      taskSessions: [runningWriter],
      historicalSessions: [],
      hasActiveSession: true,
      activeSessionRole: "writer",
      taskActivityState: "active",
    });

    expect(closedFooter.leadingActiveSession).toBeNull();
    expect(closedFooter.primaryActiveSession).toBeNull();
    expect(closedFooter.shortcuts).toEqual([]);
  });

  test("changes card layout contentRevision when active session background state changes", () => {
    const task = reviewWorkflowTask("open");
    const runningLayout = getCardLayout({
      task,
      taskSessions: [session("writer-1", { role: "writer", waitingOnBackground: false })],
      historicalSessions: [],
      hasActiveSession: true,
      activeSessionRole: "writer",
      taskActivityState: "active",
    });
    const backgroundLayout = getCardLayout({
      task,
      taskSessions: [session("writer-1", { role: "writer", waitingOnBackground: true })],
      historicalSessions: [],
      hasActiveSession: true,
      activeSessionRole: "writer",
      taskActivityState: "active",
    });
    const secondaryRunningLayout = getCardLayout({
      task,
      taskSessions: [
        session("writer-1", { role: "writer", waitingOnBackground: true }),
        session("editor-1", { role: "editor", waitingOnBackground: false }),
      ],
      historicalSessions: [],
      hasActiveSession: true,
      activeSessionRole: "writer",
      taskActivityState: "active",
    });
    const secondaryBackgroundLayout = getCardLayout({
      task,
      taskSessions: [
        session("writer-1", { role: "writer", waitingOnBackground: true }),
        session("editor-1", { role: "editor", waitingOnBackground: true }),
      ],
      historicalSessions: [],
      hasActiveSession: true,
      activeSessionRole: "writer",
      taskActivityState: "active",
    });

    expect(runningLayout.hasSessionShortcuts).toBe(false);
    expect(backgroundLayout.contentRevision).not.toBe(runningLayout.contentRevision);
    expect(secondaryBackgroundLayout.contentRevision).not.toBe(
      secondaryRunningLayout.contentRevision,
    );
  });
});
