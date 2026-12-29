import { QueryProvider } from "@/test-utils/query-provider";
import { createTaskWorkflowActionsFixture } from "@/test-utils/shared-test-fixtures";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { describe, expect, test } from "bun:test";
import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { TooltipProvider } from "@/components/ui/tooltip";
import { KanbanTaskCard } from "./kanban-task-card";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const renderCardMarkup = (props: ComponentProps<typeof KanbanTaskCard>): string =>
  renderToStaticMarkup(
    createElement(
      TaskWorkflowActionsContext,
      { value: createTaskWorkflowActionsFixture() },
      createElement(
        QueryProvider,
        null,
        createElement(TooltipProvider, null, createElement(KanbanTaskCard, props)),
      ),
    ),
  );

const noop = (): void => {};

describe("KanbanTaskCard active sessions", () => {
  test("shows no runner warning while the local runner prepares a task", () => {
    const html = renderCardMarkup({
      task: createTaskCardFixture({ runnerId: null, pendingRunnerId: TEST_RUNNER_ID }),
      taskActivityState: "idle",
      onOpenDetails: noop,
    });

    expect(html).not.toContain("Show task issues");
    expect(html).not.toContain("This computer");
  });

  test("renders active-session primary action and removes sessions section", () => {
    const task = createTaskCardFixture({
      id: "TASK-1",
      title: "Implement payment flow",
      availableActions: ["build_start", "open_builder", "open_qa"],
    });
    const historicalSessions = [
      {
        externalSessionId: "external-spec-old",
        role: "spec" as const,
        startedAt: "2026-01-10T10:00:00.000Z",
        runtimeKind: "opencode" as const,
        runnerId: TEST_RUNNER_ID,
        workingDirectory: "/repo/worktrees/spec",
        selectedModel: null,
      },
    ];

    const html = renderCardMarkup({
      task,
      historicalSessions,
      taskActivityState: "active",
      activeSessionRole: "build",
      taskSessions: [
        {
          runtimeKind: "opencode",
          runnerId: TEST_RUNNER_ID,
          workingDirectory: "/repo/worktrees/build",
          externalSessionId: "session-build",
          role: "build",
          activityState: "running",
        },
        {
          runtimeKind: "opencode",
          runnerId: TEST_RUNNER_ID,
          workingDirectory: "/repo/worktrees/qa",
          externalSessionId: "session-qa",
          role: "qa",
          activityState: "starting",
        },
      ],
      onOpenDetails: noop,
    });

    expect(html).toContain("kanban-active-session-card");
    expect(html).toContain("kanban-running-beam");
    expect(html).toContain("Builder");
    expect(html).toContain("Running");
    expect(html).not.toContain('data-slot="popover-trigger"');
    expect(html.split("kanban-running-beam")).toHaveLength(2);
    expect(html).not.toContain("Start Builder");
    expect(html).not.toContain("Start Spec");
    expect(html).not.toContain("Start Planner");
    expect(html).not.toContain("Request QA Review");
  });

  test("shows a running session that waits on background tasks with a violet glow and no ray", () => {
    const task = createTaskCardFixture({
      id: "TASK-3",
      title: "Run the long checks",
      availableActions: ["build_start", "open_builder"],
    });

    const html = renderCardMarkup({
      task,
      taskActivityState: "active",
      activeSessionRole: "build",
      taskSessions: [
        {
          runtimeKind: "claude",
          runnerId: TEST_RUNNER_ID,
          workingDirectory: "/repo/worktrees/build",
          externalSessionId: "session-build",
          role: "build",
          activityState: "running",
          waitingOnBackground: true,
        },
      ],
      onOpenDetails: noop,
    });

    expect(html).not.toContain("kanban-active-session-card");
    expect(html).not.toContain("kanban-running-beam");
    expect(html).toContain("kanban-background-card");
    expect(html).toContain("Running");
    expect(html).toContain('title="Running and waiting on background tasks"');
    expect(html).toContain("lucide-hourglass");
  });

  test("hides workflow action footer for closed tasks", () => {
    const task = createTaskCardFixture({
      id: "TASK-CLOSED",
      title: "Archived task",
      status: "closed",
      availableActions: ["build_start", "open_builder", "open_qa"],
    });
    const historicalSessions = [
      {
        externalSessionId: "external-spec",
        role: "spec" as const,
        startedAt: "2026-01-10T10:00:00.000Z",
        runtimeKind: "opencode" as const,
        runnerId: TEST_RUNNER_ID,
        workingDirectory: "/repo/worktrees/spec",
        selectedModel: null,
      },
      {
        externalSessionId: "external-builder",
        role: "build" as const,
        startedAt: "2026-01-11T10:00:00.000Z",
        runtimeKind: "opencode" as const,
        runnerId: TEST_RUNNER_ID,
        workingDirectory: "/repo/worktrees/build",
        selectedModel: null,
      },
    ];

    const html = renderCardMarkup({
      task,
      historicalSessions,
      taskActivityState: "idle",
      taskSessions: [],
      onOpenDetails: noop,
    });

    expect(html).toContain("Archived task");
    expect(html).not.toContain("Start Builder");
    expect(html).not.toContain("Open Builder");
    expect(html).not.toContain("Open Spec");
    expect(html).not.toContain("Open QA");
    expect(html).not.toContain('data-slot="popover-trigger"');
  });

  test("renders task labels alongside the current task header layout", () => {
    const task = createTaskCardFixture({
      id: "TASK-8",
      title: "Polish Kanban metadata",
      issueType: "feature",
      priority: 1,
      labels: ["frontend", "phase:open", "ux"],
    });

    const html = renderCardMarkup({
      task,
      taskActivityState: "idle",
      taskSessions: [],
      onOpenDetails: noop,
    });

    expect(html).toContain("frontend");
    expect(html).toContain("ux");
    expect(html).toContain("phase:open");
    expect(html).toContain("TASK-8");
    expect(html).toContain("Feature");
    expect(html).toContain("P1");
    expect(html).not.toContain(">Open<");
  });

  test("renders a pull request link badge when the task is linked to a PR", () => {
    const task = createTaskCardFixture({
      id: "TASK-4",
      title: "Ship approval flow",
      pullRequest: {
        providerId: "github",
        number: 110,
        url: "https://github.com/openai/openducktor/pull/110",
        state: "open",
        createdAt: "2026-03-12T12:24:09Z",
        updatedAt: "2026-03-12T12:24:09Z",
        lastSyncedAt: undefined,
        mergedAt: undefined,
        closedAt: undefined,
      },
    });

    const html = renderCardMarkup({
      task,
      taskActivityState: "idle",
      taskSessions: [],
      onOpenDetails: noop,
    });

    expect(html).toContain("PR #110");
  });

  test("renders compact task identity without labels or visible task id", () => {
    const task = createTaskCardFixture({
      id: "TASK-COMPACT",
      title: "Compact card title",
      issueType: "feature",
      priority: 1,
      labels: ["frontend", "phase:open"],
      availableActions: ["set_spec"],
    });

    const html = renderCardMarkup({
      task,
      taskCardView: "compact",
      taskActivityState: "idle",
      taskSessions: [],
      onOpenDetails: noop,
    });

    expect(html).toContain('aria-label="Issue type: Feature"');
    expect(html).toContain('aria-label="Priority: High"');
    expect(html).toContain('aria-label="Copy task ID"');
    expect(html).toContain("Compact card title");
    expect(html).not.toContain("frontend");
    expect(html).not.toContain("phase:open");
    expect(html).not.toContain(">TASK-COMPACT<");
    expect(html).not.toContain(">P1<");
    expect(html.indexOf('aria-label="Issue type: Feature"')).toBeLessThan(
      html.indexOf('aria-label="Priority: High"'),
    );
    expect(html.indexOf('aria-label="Priority: High"')).toBeLessThan(
      html.indexOf('aria-label="Open details for Compact card title"'),
    );
  });
});

describe("KanbanTaskCard merged task branch", () => {
  test("shows the merged badge and proposes Close Task", () => {
    const task = createTaskCardFixture({
      id: "TASK-1",
      title: "Implement payment flow",
      status: "human_review",
      availableActions: ["human_approve"],
    });

    const html = renderCardMarkup({
      task,
      taskActivityState: "idle",
      mergedTarget: "origin/main",
      onOpenDetails: noop,
    });

    expect(html).toContain('data-testid="kanban-task-merged-badge"');
    expect(html).toMatch(/<button[^>]*>.*Close Task<\/button>/s);
  });

  test("shows why the pull request sync could not close the task, and proposes Close Task", () => {
    const task = createTaskCardFixture({
      id: "TASK-1",
      status: "human_review",
      availableActions: ["human_approve"],
    });

    const html = renderCardMarkup({
      task,
      taskActivityState: "idle",
      autoCloseFailure: "Pull request merged, but the task did not close. A chat needs it.",
      onOpenDetails: noop,
    });

    expect(html).toContain("Show task issues");
    expect(html).not.toContain("Pull request merged, but the task did not close. A chat needs it.");
    expect(html).toMatch(/<button[^>]*>.*Close Task<\/button>/s);
  });

  test("shows no merged badge for a task branch that is not merged", () => {
    const task = createTaskCardFixture({
      id: "TASK-1",
      status: "human_review",
      availableActions: ["human_approve"],
    });

    const html = renderCardMarkup({
      task,
      taskActivityState: "idle",
      onOpenDetails: noop,
    });

    expect(html).not.toContain("kanban-task-merged-badge");
    expect(html).not.toContain("Close Task");
  });
});
