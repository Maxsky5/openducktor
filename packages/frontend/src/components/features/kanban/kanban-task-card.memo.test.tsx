import { QueryProvider } from "@/test-utils/query-provider";
import { createElement, type ComponentProps } from "react";
import { createTaskWorkflowActionsFixture } from "@/test-utils/shared-test-fixtures";
import {
  TaskWorkflowActionsContext,
  type TaskWorkflowActions,
} from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { KanbanTaskCard as ProductionKanbanTaskCard } from "./kanban-task-card";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const workflowActions = createTaskWorkflowActionsFixture();
const KanbanTaskCard = ({
  actions = workflowActions,
  ...props
}: ComponentProps<typeof ProductionKanbanTaskCard> & { actions?: TaskWorkflowActions }) =>
  createElement(
    TaskWorkflowActionsContext,
    { value: actions },
    createElement(QueryProvider, null, createElement(ProductionKanbanTaskCard, props)),
  );

const noop = (): void => {};

describe("KanbanTaskCard rerender behavior", () => {
  test("keeps markup stable when equivalent cloned props are provided", () => {
    const task = createTaskCardFixture({
      id: "TASK-1",
      title: "Memoized card",
      status: "in_progress",
      availableActions: ["open_builder"],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const taskSessions = [
      {
        runtimeKind: "opencode" as const,
        runnerId: TEST_RUNNER_ID,
        workingDirectory: "/repo/worktrees/build",
        externalSessionId: "session-1",
        role: "build" as const,
        activityState: "running" as const,
      },
    ];

    const { rerender, container, unmount } = render(
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={task}
          taskActivityState="active"
          taskSessions={taskSessions}
          onOpenDetails={noop}
        />
      </MemoryRouter>,
    );

    const initialHtml = container.innerHTML;

    rerender(
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={{ ...task }}
          taskActivityState="active"
          taskSessions={taskSessions.map((session) => ({ ...session }))}
          onOpenDetails={noop}
        />
      </MemoryRouter>,
    );

    expect(container.innerHTML).toBe(initialHtml);
    unmount();
  });

  test("updates rendered actions when task workflow actions change", () => {
    const baseTask = createTaskCardFixture({
      id: "TASK-2",
      title: "Workflow card",
      status: "in_progress",
      availableActions: ["open_builder"],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const { rerender, container, unmount } = render(
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={baseTask}
          taskActivityState="idle"
          taskSessions={[]}
          onOpenDetails={noop}
        />
      </MemoryRouter>,
    );

    expect(container.innerHTML).toContain("Open Builder");

    rerender(
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={{
            ...baseTask,
            availableActions: ["human_request_changes"],
            updatedAt: "2026-01-01T00:00:01.000Z",
          }}
          taskActivityState="idle"
          taskSessions={[]}
          onOpenDetails={noop}
        />
      </MemoryRouter>,
    );

    expect(container.innerHTML).toContain("Request Changes");
    unmount();
  });

  test("updates waiting-input visual state when activity changes", () => {
    const task = createTaskCardFixture({
      id: "TASK-3",
      status: "in_progress",
      availableActions: ["open_builder"],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const { rerender, container, unmount } = render(
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={task}
          taskActivityState="active"
          taskSessions={[
            {
              runtimeKind: "opencode",
              runnerId: TEST_RUNNER_ID,
              workingDirectory: "/repo/worktrees/build",
              externalSessionId: "session-1",
              role: "build",
              activityState: "running",
            },
          ]}
          onOpenDetails={noop}
        />
      </MemoryRouter>,
    );

    expect(container.innerHTML).toContain("kanban-active-session-card");

    rerender(
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={task}
          taskActivityState="waiting_input"
          taskSessions={[
            {
              runtimeKind: "opencode",
              runnerId: TEST_RUNNER_ID,
              workingDirectory: "/repo/worktrees/build",
              externalSessionId: "session-1",
              role: "build",
              activityState: "waiting_input",
            },
          ]}
          onOpenDetails={noop}
        />
      </MemoryRouter>,
    );

    expect(container.innerHTML).toContain("kanban-waiting-input-card");
    expect(container.innerHTML).not.toContain("kanban-running-beam");
    unmount();
  });

  test("updates the Background style when a running session starts to wait on background tasks", () => {
    const task = createTaskCardFixture({
      id: "TASK-4",
      status: "in_progress",
      availableActions: ["open_builder"],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const card = (waitingOnBackground: boolean) => (
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={task}
          taskActivityState="active"
          hasActiveSession
          activeSessionRole="build"
          taskSessions={[
            {
              runtimeKind: "opencode",
              runnerId: TEST_RUNNER_ID,
              workingDirectory: "/repo/worktrees/build",
              externalSessionId: "session-1",
              role: "build",
              activityState: "running",
              waitingOnBackground,
            },
          ]}
          onOpenDetails={noop}
        />
      </MemoryRouter>
    );

    const { rerender, container, unmount } = render(card(false));
    expect(container.innerHTML).toContain("kanban-active-session-card");

    rerender(card(true));

    expect(container.innerHTML).toContain("kanban-background-card");
    expect(container.innerHTML).not.toContain("kanban-running-beam");
    unmount();
  });

  test("updates open-session action when same-id session identity changes", () => {
    const task = createTaskCardFixture({
      id: "TASK-5",
      status: "in_progress",
      availableActions: ["open_builder"],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const onOpenSession = mock(() => {});
    const actions = createTaskWorkflowActionsFixture({ onOpenSession });

    const { rerender, getByRole, unmount } = render(
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={task}
          taskActivityState="active"
          hasActiveSession
          activeSessionRole="build"
          taskSessions={[
            {
              runtimeKind: "opencode",
              runnerId: TEST_RUNNER_ID,
              workingDirectory: "/repo/worktrees/build-a",
              externalSessionId: "shared-session",
              role: "build",
              activityState: "running",
            },
          ]}
          onOpenDetails={noop}

          actions={actions}
        />
      </MemoryRouter>,
    );

    rerender(
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={task}
          taskActivityState="active"
          hasActiveSession
          activeSessionRole="build"
          taskSessions={[
            {
              runtimeKind: "codex",
              runnerId: TEST_RUNNER_ID,
              workingDirectory: "/repo/worktrees/build-b",
              externalSessionId: "shared-session",
              role: "build",
              activityState: "running",
            },
          ]}
          onOpenDetails={noop}

          actions={actions}
        />
      </MemoryRouter>,
    );

    fireEvent.click(getByRole("button", { name: /Builder/ }));

    expect(onOpenSession).toHaveBeenCalledTimes(1);
    expect(onOpenSession).toHaveBeenCalledWith(
      "TASK-5",
      "build",
      expect.objectContaining({
        session: expect.objectContaining({
          externalSessionId: "shared-session",
          runtimeKind: "codex",
          workingDirectory: "/repo/worktrees/build-b",
        }),
      }),
    );
    expect(onOpenSession).not.toHaveBeenCalledWith(
      "TASK-5",
      "build",
      expect.objectContaining({
        session: expect.objectContaining({
          externalSessionId: "shared-session",
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktrees/build-a",
        }),
      }),
    );
    unmount();
  });

  test("rerenders when visible task labels change", () => {
    const task = createTaskCardFixture({
      id: "TASK-4",
      title: "Labels card",
      labels: ["frontend"],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const { rerender, container, unmount } = render(
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={task}
          taskActivityState="idle"
          taskSessions={[]}
          onOpenDetails={noop}
        />
      </MemoryRouter>,
    );

    expect(container.innerHTML).toContain("frontend");

    rerender(
      <MemoryRouter initialEntries={["/kanban"]}>
        <KanbanTaskCard
          task={{ ...task, labels: ["backend"], updatedAt: "2026-01-01T00:00:01.000Z" }}
          taskActivityState="idle"
          taskSessions={[]}
          onOpenDetails={noop}
        />
      </MemoryRouter>,
    );

    expect(container.innerHTML).toContain("backend");
    expect(container.innerHTML).not.toContain("frontend");
    unmount();
  });
});
