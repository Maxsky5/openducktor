import { builtinNotificationPresentation } from "../test-support/workflow-fixtures";
import { describe, expect, test } from "bun:test";
import type { NotificationKind, NotificationOccurrence } from "@openducktor/contracts";
import { buildNotificationCopy } from "./notification-copy";
import { buildSessionStartErrorOccurrence } from "@openducktor/core";

const EVENT_CASES = [
  ["agent.permission_requested", "Builder", "Needs your attention."],
  ["agent.question_asked", "Builder", "Needs your attention."],
  ["agent.session_error", "Builder", "Needs your attention."],
  ["agent.session_started", "Builder", "Session started."],
  ["agent.session_idle", "Builder", "Needs your attention."],
  ["workflow.spec_ready", "Spec ready", "Task is ready for planning."],
  ["workflow.ready_for_dev", "Ready for dev", "The plan is ready. Start Builder to implement it."],
  ["workflow.in_progress", "In progress", "Work has started on this task."],
  ["workflow.blocked", "Blocked", "This task needs your input before work can continue."],
  ["workflow.ai_review", "Ready for QA", "The implementation is ready for QA review."],
  ["workflow.human_review", "Review", "Review the changes and approve or request updates."],
  ["workflow.closed", "Closed", "This task is closed."],
] as const satisfies readonly (readonly [NotificationKind, string, string])[];

const occurrence = (kind: NotificationKind): NotificationOccurrence => ({
  occurrenceId: `${kind}:/repo:task-1:event-1`,
  kind,
  ...(kind.startsWith("workflow.")
    ? builtinNotificationPresentation(kind)
    : { sessionLabel: "Builder" }),
  workspaceId: "workspace-1",
  repositoryLabel: "Repo",
  task: { id: "task-1", title: "Build notifications" },
  role: "build",
  status: "Needs your attention.",
  navigationTarget: {
    type: "agent_studio_task",
    workspaceId: "workspace-1",
    taskId: "task-1",
  },
});

describe("notification copy", () => {
  test.each([
    undefined,
    "",
    "  Connection failed.\nStart the runtime.  ",
    '{"message":"Connection failed. Start the runtime."}',
    '{"error":{"message":"Connection failed. Start the runtime."}}',
  ])("uses available start failure details in shared copy: %s", (message) => {
    const event = buildSessionStartErrorOccurrence(
      { workspaceId: "workspace-1", repositoryLabel: "Repo" },
      {
        taskId: "task-1",
        taskTitle: "Build notifications",
        role: "build",
        roleLabel: "Builder",
        launchAttemptId: "launch-1",
      },
      message,
    );
    expect(buildNotificationCopy(event)).toEqual({
      title: "Builder - Build notifications",
      body: message
        ? "Connection failed. Start the runtime."
        : "The session failed. Open it for details.",
    });
  });

  test("shows the event and Task title without the Task ID", () => {
    const occurrence: NotificationOccurrence = {
      occurrenceId: "workflow.blocked:/repo:task-1:event-1",
      kind: "workflow.blocked",
      ...builtinNotificationPresentation("workflow.blocked"),
      workspaceId: "workspace-1",
      repositoryLabel: "Repo",
      task: { id: "task-1", title: "Build notifications" },
      role: "build",
      sessionLabel: "Builder session",
      status: "Task Blocked and needs attention.",
      navigationTarget: {
        type: "agent_studio_task",
        workspaceId: "workspace-1",
        taskId: "task-1",
        preferredRole: "build",
      },
    };

    expect(buildNotificationCopy(occurrence)).toEqual({
      title: "Blocked - Build notifications",
      body: "This task needs your input before work can continue.",
    });
  });

  test("names a task that the pull request sync could not close", () => {
    const occurrence: NotificationOccurrence = {
      occurrenceId: "task.auto_close_blocked:/repo:task-1:2026-11-03T10:00:00.000Z",
      kind: "task.auto_close_blocked",
      workspaceId: "workspace-1",
      repositoryLabel: "Repo",
      task: { id: "task-1", title: "Build notifications" },
      status: "Its pull request merged, but the task could not close. Open the task to see why.",
      navigationTarget: { type: "kanban_task", workspaceId: "workspace-1", taskId: "task-1" },
    };

    expect(buildNotificationCopy(occurrence)).toEqual({
      title: "Task not closed - Build notifications",
      body: "Its pull request merged, but the task could not close. Open the task to see why.",
    });
  });

  test.each([
    [{ task: { id: "task-1", title: "Build notifications" } }, "Build notifications"],
    [{ sessionLabel: "Review the cache" }, "Review the cache"],
  ])("names the session of an ended snooze", (owner, title) => {
    const occurrence: NotificationOccurrence = {
      occurrenceId: "session.snooze_ended:workspace-1:chat:1700000000000",
      kind: "session.snooze_ended",
      workspaceId: "workspace-1",
      repositoryLabel: "Repo",
      ...owner,
      status: "Back in the session list of Repo.",
      navigationTarget: {
        type: "agent_session",
        workspaceId: "workspace-1",
        session: {
          runnerId: "runner-1",
          externalSessionId: "session-1",
          runtimeKind: "codex",
          workingDirectory: "/repo",
        },
      },
    };

    expect(buildNotificationCopy(occurrence)).toEqual({
      title: `Snooze ended - ${title}`,
      body: "Back in the session list of Repo.",
    });
  });

  test.each([
    ["session.auto_archived", "Session archived"],
    ["session.auto_archive_blocked", "Session not archived"],
  ] as const)("names the chat of a %s notification", (kind, label) => {
    const occurrence: NotificationOccurrence = {
      occurrenceId: `${kind}:workspace-1:chat-1:1700000000000`,
      kind,
      workspaceId: "workspace-1",
      repositoryLabel: "Repo",
      sessionLabel: "Fix the cache",
      status: "Its pull request merged.",
      navigationTarget: {
        type: "archived_workspace_session",
        workspaceId: "workspace-1",
        sessionId: "chat-1",
      },
    };

    expect(buildNotificationCopy(occurrence)).toEqual({
      title: `${label} - Fix the cache`,
      body: "Its pull request merged.",
    });
  });

  test("removes Markdown marks from native notification text", () => {
    const occurrence: NotificationOccurrence = {
      occurrenceId: "agent.session_idle:/repo:task-1:cycle-1",
      kind: "agent.session_idle",
      sessionLabel: "Builder",
      workspaceId: "workspace-1",
      repositoryLabel: "Repo",
      task: { id: "task-1", title: "Build **notifications**" },
      role: "build",
      status: "Ready with **bold**, `code`, and [a link](https://example.com).",
      navigationTarget: {
        type: "agent_studio_task",
        workspaceId: "workspace-1",
        taskId: "task-1",
      },
    };

    expect(buildNotificationCopy(occurrence)).toEqual({
      title: "Builder - Build notifications",
      body: "Ready with bold, code, and a link.",
    });
  });

  test("ends a Markdown heading as a sentence and drops list marks", () => {
    const occurrence: NotificationOccurrence = {
      occurrenceId: "agent.session_idle:/repo:task-1:cycle-2",
      kind: "agent.session_idle",
      sessionLabel: "Verifier",
      workspaceId: "workspace-1",
      repositoryLabel: "Repo",
      task: { id: "task-1", title: "Fix the series" },
      role: "bug_verifier",
      status: "## Verdict: fixed\n\nThe test passed.\n\n## Checks\n\n- 3 runs\n1. Lint",
      navigationTarget: { type: "agent_studio_task", workspaceId: "workspace-1", taskId: "task-1" },
    };

    expect(buildNotificationCopy(occurrence).body).toBe(
      "Verdict: fixed. The test passed. Checks. 3 runs Lint",
    );
  });

  for (const [kind, eventLabel, body] of EVENT_CASES) {
    test(`formats ${kind}`, () => {
      const copy = buildNotificationCopy(occurrence(kind));

      expect(copy).toEqual({
        title: `${eventLabel} - Build notifications`,
        body,
      });
      expect(copy.title).not.toContain("task-1");
      expect(copy.body).not.toContain("task-1");
    });
  }

  test.each([
    ["spec", "Spec"],
    ["planner", "Planner"],
    ["build", "Builder"],
    ["qa", "QA"],
  ] as const)("uses the %s role in agent titles", (role, label) => {
    expect(
      buildNotificationCopy({ ...occurrence("agent.session_idle"), role, sessionLabel: label })
        .title,
    ).toBe(`${label} - Build notifications`);
  });

  test("bounds long titles and bodies without adding repository context", () => {
    const input = occurrence("agent.session_idle");
    input.task = { id: "task-1", title: "a".repeat(300) };
    input.status = "b".repeat(600);
    const copy = buildNotificationCopy(input);
    expect(copy.title.length).toBe(180);
    expect(copy.title.startsWith("Builder - ")).toBe(true);
    expect(copy.body).toBe("b".repeat(500));
  });

  test("uses a session label when no Task title or role is available", () => {
    const input = occurrence("agent.session_started");
    input.task = { id: "task-1" };
    delete input.role;
    input.sessionLabel = "Background session";

    expect(buildNotificationCopy(input)).toEqual({
      title: "Background session",
      body: "Session started.",
    });
  });
});
