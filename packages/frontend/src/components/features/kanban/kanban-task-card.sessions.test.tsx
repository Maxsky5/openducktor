import { QueryProvider } from "@/test-utils/query-provider";
import { createTaskWorkflowActionsFixture } from "@/test-utils/shared-test-fixtures";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { describe, expect, mock, test } from "bun:test";
import { act, fireEvent, render } from "@testing-library/react";
import type { AgentSessionRecord } from "@openducktor/contracts";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { KanbanTaskCard } from "./kanban-task-card";
import {
  BUILTIN_ROLES,
  createTaskWorkflow,
  resolveWorkspaceBoard,
  type WorkflowRoleId,
} from "@openducktor/workflows";
import {
  createWorkflowTaskCardFixture,
  reviewTaskDefinition,
  reviewTaskPromptTemplates,
  reviewTaskRoles,
} from "@openducktor/workflows/test-support";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const noop = (): void => {};
const session = (role: WorkflowRoleId): AgentSessionRecord & { role: WorkflowRoleId } => ({
  externalSessionId: `${role}-session`,
  runtimeKind: "codex",
  runnerId: TEST_RUNNER_ID,
  workingDirectory: `/repo/${role}`,
  role,
  startedAt: "2026-10-01T10:00:00Z",
  selectedModel: null,
});
type CardTestProps = ComponentProps<typeof KanbanTaskCard> & {
  onLaunch: ReturnType<typeof mock>;
  onOpenSession: ReturnType<typeof mock>;
  onResetImplementation: ReturnType<typeof mock>;
};
const cardProps = (): CardTestProps => ({
  onLaunch: mock(noop),
  task: createTaskCardFixture({
    status: "ready_for_dev",
    availableActions: ["build_start", "reset_implementation"],
  }),
  historicalSessions: [session("qa"), session("planner"), session("build"), session("spec")],
  taskActivityState: "idle",
  onOpenDetails: mock(noop),
  onOpenSession: mock(noop),
  onResetImplementation: mock(noop),
});

function Card(props: CardTestProps) {
  return (
    <MemoryRouter>
      <QueryProvider>
        <TooltipProvider>
          <TaskWorkflowActionsContext
            value={createTaskWorkflowActionsFixture(
              { onLaunch: props.onLaunch, onOpenSession: props.onOpenSession },
              {
                onConfirm: (taskId, action) => {
                  if (action === "reset_implementation") props.onResetImplementation(taskId);
                },
              },
            )}
          >
            <KanbanTaskCard {...props} />
          </TaskWorkflowActionsContext>
        </TooltipProvider>
      </QueryProvider>
    </MemoryRouter>
  );
}

describe("Kanban card session shortcuts", () => {
  test("opens one warning for a failed close and repeated status failures on a compact card", () => {
    const props = cardProps();
    const reason = "Restart the runtime.";
    const close = "Archive the dependent chat.";
    const taskSessions = [session("build"), session("qa")].map((record) => ({
      ...record,
      activityState: "idle" as const,
      statusUnavailableReason: reason,
    }));
    const view = render(
      <Card
        {...props}
        taskCardView="compact"
        autoCloseFailure={close}
        taskSessions={taskSessions}
      />,
    );
    try {
      expect(view.container.textContent).not.toContain(close);
      expect(view.container.textContent).not.toContain(reason);
      fireEvent.click(view.getByRole("button", { name: "Show task issues" }));
      expect(view.getByText(close)).toBeDefined();
      expect(view.getAllByText(reason)).toHaveLength(1);
      expect(props.onOpenDetails).not.toHaveBeenCalled();
      view.rerender(<Card {...props} taskCardView="compact" />);
      expect(view.queryByRole("button", { name: "Show task issues" })).toBeNull();
      expect(view.queryByText(close)).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("shows a changing status failure without confirming stale running or hiding input", () => {
    const props = cardProps();
    props.task = createTaskCardFixture({
      status: "in_progress",
      availableActions: ["open_builder"],
    });
    const unavailable = {
      ...session("build"),
      activityState: "running" as const,
      statusUnavailableReason: "Reconnect the Claude runtime.",
    };
    const view = render(<Card {...props} taskSessions={[unavailable]} />);
    try {
      expect(view.queryByText(unavailable.statusUnavailableReason)).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Show task issues" }));
      expect(view.getByRole("dialog", { name: "Task issues" }).textContent).toContain(
        unavailable.statusUnavailableReason,
      );
      expect(view.queryByText("Running")).toBeNull();
      expect(view.container.querySelector(".kanban-running-beam")).toBeNull();
      const next = { ...unavailable, statusUnavailableReason: "Update Claude Code." };
      view.rerender(<Card {...props} taskSessions={[next]} />);
      expect(view.getByRole("dialog", { name: "Task issues" }).textContent).toContain(
        next.statusUnavailableReason,
      );
      expect(view.queryByText(/Reconnect the Claude runtime/)).toBeNull();
      view.rerender(
        <Card
          {...props}
          hasActiveSession
          activeSessionRole="build"
          taskActivityState="waiting_input"
          taskSessions={[{ ...next, activityState: "waiting_input" }]}
        />,
      );
      expect(view.getByRole("button", { name: "Builder Waiting input" })).toBeDefined();
      expect(view.getByRole("dialog", { name: "Task issues" }).textContent).toContain(
        next.statusUnavailableReason,
      );
      const confirmed = {
        ...unavailable,
        externalSessionId: "confirmed-build",
        startedAt: "2026-09-01T10:00:00Z",
        statusUnavailableReason: null,
      };
      view.rerender(
        <Card
          {...props}
          hasActiveSession
          activeSessionRole="build"
          taskActivityState="active"
          taskSessions={[next, confirmed]}
        />,
      );
      fireEvent.click(view.getByRole("button", { name: "Builder Running" }));
      expect(props.onOpenSession).toHaveBeenLastCalledWith(props.task.id, "build", {
        session: confirmed,
      });
      expect(view.getByRole("dialog", { name: "Task issues" }).textContent).toContain(
        next.statusUnavailableReason,
      );
      view.rerender(<Card {...props} taskSessions={[{ ...next, activityState: "error" }]} />);
      expect(view.getByRole("dialog", { name: "Task issues" }).textContent).toContain(
        "Builder error",
      );
      expect(view.container.querySelector(".kanban-running-beam")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  for (const taskCardView of ["normal", "compact"] as const) {
    test(`shows each role and opens Planner above Start Builder in ${taskCardView} mode`, () => {
      const props = { ...cardProps(), taskCardView };
      const view = render(<Card {...props} />);
      try {
        const controls = view
          .getAllByRole("button")
          .filter((button) => button.getAttribute("aria-label")?.endsWith(" session"));
        expect(controls.map((button) => button.textContent)).toEqual([
          "Spec",
          "Planner",
          "Builder",
          "QA",
        ]);
        const planner = view.getByRole("button", { name: "Open Planner session" });
        fireEvent.click(planner);
        expect(props.onOpenSession).toHaveBeenCalledWith(props.task.id, "planner", {
          session: session("planner"),
        });
        expect(props.onLaunch).not.toHaveBeenCalled();
        expect(props.onOpenDetails).not.toHaveBeenCalled();
        fireEvent.click(view.getByRole("button", { name: "Start Builder" }));
        expect(props.onLaunch).toHaveBeenCalledTimes(1);
        fireEvent.click(view.getByRole("button", { name: "Open workflow actions menu" }));
        expect(view.getByRole("button", { name: "Reset Implementation" })).toBeDefined();
        expect(view.queryByRole("button", { name: "Open Planner" })).toBeNull();
        expect(view.queryByRole("button", { name: "Open Builder" })).toBeNull();
        expect(props.onOpenDetails).not.toHaveBeenCalled();
        expect(view.queryByRole("button", { name: "Open" })).toBeNull();
        fireEvent.click(view.getByRole("button", { name: `Open details for ${props.task.title}` }));
        expect(props.onOpenDetails).toHaveBeenCalledTimes(1);
        expect(props.onOpenDetails).toHaveBeenCalledWith(props.task.id);
      } finally {
        view.unmount();
      }
    });
  }

  test("links the role sessions of a workflow without Open buttons", () => {
    const workflow = createTaskWorkflow(reviewTaskDefinition(), reviewTaskPromptTemplates, [
      ...reviewTaskRoles,
      ...BUILTIN_ROLES,
    ]);
    const task = createWorkflowTaskCardFixture(
      workflow,
      resolveWorkspaceBoard([{ workflow, latest: true }]),
      { id: "TASK-9" },
    );
    const props = { ...cardProps(), task, historicalSessions: [session("writer")] };
    const view = render(<Card {...props} />);
    try {
      fireEvent.click(view.getByRole("button", { name: "Open Writer session" }));
      expect(props.onOpenSession).toHaveBeenCalledWith("TASK-9", "writer", {
        session: session("writer"),
      });
    } finally {
      view.unmount();
    }
  });

  test("shows an active session as the primary button in a workflow without Open buttons", () => {
    const workflow = createTaskWorkflow(reviewTaskDefinition(), reviewTaskPromptTemplates, [
      ...reviewTaskRoles,
      ...BUILTIN_ROLES,
    ]);
    const board = resolveWorkspaceBoard([{ workflow, latest: true }]);
    const openTask = createWorkflowTaskCardFixture(workflow, board, { id: "TASK-10" });
    const writingTask = createWorkflowTaskCardFixture(workflow, board, {
      id: "TASK-10",
      status: "writing",
    });
    const runningWriter = { ...session("writer"), activityState: "running" as const };
    const props = {
      ...cardProps(),
      task: openTask,
      historicalSessions: [],
      hasActiveSession: true,
      activeSessionRole: "writer",
      taskActivityState: "active" as const,
      taskSessions: [runningWriter],
    };
    const view = render(<Card {...props} />);
    try {
      const button = view.getByRole("button", { name: "Writer Running" });
      expect(button.getAttribute("data-kanban-control")).toBe("primary");
      expect(view.queryByRole("button", { name: "Open Writer session" })).toBeNull();
      expect(view.queryByRole("button", { name: "Open workflow actions menu" })).toBeNull();
      fireEvent.click(button);
      expect(props.onOpenSession).toHaveBeenLastCalledWith("TASK-10", "writer", {
        session: runningWriter,
      });

      // Another available non-session action moves into the menu instead of hijacking the button.
      view.rerender(<Card {...props} task={writingTask} />);
      const writingButton = view.getByRole("button", { name: "Writer Running" });
      expect(writingButton.getAttribute("data-kanban-control")).toBe("primary");
      expect(view.queryByRole("button", { name: "Open Writer session" })).toBeNull();
      fireEvent.click(writingButton);
      expect(props.onOpenSession).toHaveBeenCalledTimes(2);
      expect(props.onOpenSession).toHaveBeenLastCalledWith("TASK-10", "writer", {
        session: runningWriter,
      });
      expect(props.onResetImplementation).not.toHaveBeenCalled();
      fireEvent.click(view.getByRole("button", { name: "Open workflow actions menu" }));
      expect(view.getByRole("button", { name: "Drop review" })).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("opens compact details from type, priority, and title controls", () => {
    const props = cardProps();
    props.task = { ...props.task, issueType: "feature", priority: 1 };
    const view = render(<Card {...props} taskCardView="compact" />);
    try {
      for (const name of [
        "Issue type: Feature",
        "Priority: High",
        `Open details for ${props.task.title}`,
      ]) {
        fireEvent.click(view.getByRole("button", { name }));
      }
      expect(props.onOpenDetails).toHaveBeenCalledTimes(3);
      expect(props.onOpenDetails).toHaveBeenCalledWith(props.task.id);
      expect(props.onOpenSession).not.toHaveBeenCalled();
      expect(props.onLaunch).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  test("opens the step of a main action without a session, where the session starts", () => {
    const props = cardProps();
    props.task = createTaskCardFixture({
      status: "in_progress",
      availableActions: ["open_builder"],
    });
    props.historicalSessions = [];
    const view = render(<Card {...props} />);
    try {
      const builder = view.getByRole("button", { name: "Open Builder" });
      expect(builder.hasAttribute("disabled")).toBe(false);
      fireEvent.click(builder);
      expect(props.onOpenSession).toHaveBeenCalledWith(props.task.id, "build");
      expect(props.onLaunch).not.toHaveBeenCalled();
      expect(view.queryByRole("button", { name: "Open Builder session" })).toBeNull();
      expect(view.queryByRole("button", { name: "Open workflow actions menu" })).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("omits only the exact main session and updates selection when live start times change", () => {
    const props = cardProps();
    props.hasActiveSession = true;
    props.activeSessionRole = "build";
    props.taskActivityState = "active";
    const older = {
      ...session("build"),
      externalSessionId: "shared-id",
      runtimeKind: "opencode" as const,
      activityState: "running" as const,
    };
    const newer = {
      ...older,
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/new-build",
      startedAt: "2026-10-01T11:00:00Z",
    };
    props.historicalSessions = [{ ...session("planner"), externalSessionId: "shared-id" }];
    props.taskSessions = [older, newer];
    const view = render(<Card {...props} />);
    try {
      expect(view.queryByRole("button", { name: "Open Builder session" })).toBeNull();
      expect(view.queryByRole("button", { name: "Start Builder" })).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Open Planner session" }));
      expect(props.onOpenSession).toHaveBeenLastCalledWith(props.task.id, "planner", {
        session: props.historicalSessions[0],
      });
      fireEvent.click(view.getByRole("button", { name: "Builder Running" }));
      expect(props.onOpenSession).toHaveBeenLastCalledWith(props.task.id, "build", {
        session: newer,
      });
      const updatedOlder = { ...older, startedAt: "2026-10-01T12:00:00Z" };
      view.rerender(<Card {...props} taskSessions={[updatedOlder, newer]} />);
      fireEvent.click(view.getByRole("button", { name: "Builder Running" }));
      expect(props.onOpenSession).toHaveBeenLastCalledWith(props.task.id, "build", {
        session: updatedOlder,
      });
      view.rerender(
        <Card
          {...props}
          historicalSessions={[{ ...updatedOlder, role: "planner" }]}
          taskSessions={[updatedOlder, newer]}
        />,
      );
      expect(view.queryByRole("button", { name: "Open Planner session" })).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Open workflow actions menu" }));
      expect(view.queryByRole("button", { name: "Open Planner" })).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("keeps focus on retained controls and repairs it when a shortcut becomes the main session", () => {
    const props = cardProps();
    const view = render(<Card {...props} />);
    try {
      const planner = view.getByRole("button", { name: "Open Planner session" });
      act(() => planner.focus());
      view.rerender(<Card {...props} taskCardView="compact" />);
      expect(document.activeElement).toBe(planner);
      act(() => view.getByRole("button", { name: "Open Builder session" }).focus());
      view.rerender(
        <Card
          {...props}
          taskCardView="compact"
          hasActiveSession
          activeSessionRole="build"
          taskActivityState="active"
          taskSessions={[{ ...session("build"), activityState: "starting" }]}
        />,
      );
      expect(view.queryByRole("button", { name: "Open Builder session" })).toBeNull();
      expect(document.activeElement).toBe(view.getByRole("button", { name: "Builder Starting" }));
      view.rerender(
        <Card {...props} task={createTaskCardFixture({ ...props.task, status: "closed" })} />,
      );
      expect(document.activeElement).toBe(
        view.getByRole("button", { name: `Open details for ${props.task.title}` }),
      );
      expect(view.container.querySelector("[data-kanban-session-shortcuts]")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("keeps the copy control focused when card density changes", () => {
    const props = cardProps();
    const view = render(<Card {...props} />);
    try {
      act(() => view.getByRole("button", { name: "Copy task ID" }).focus());
      view.rerender(<Card {...props} taskCardView="compact" />);
      expect(document.activeElement).toBe(view.getByRole("button", { name: "Copy task ID" }));
      view.rerender(<Card {...props} taskCardView="normal" />);
      expect(document.activeElement).toBe(view.getByRole("button", { name: "Copy task ID" }));
    } finally {
      view.unmount();
    }
  });

  test("disables pending workflow controls without disabling session navigation", () => {
    const props = cardProps();
    props.task = {
      ...props.task,
      availableActions: ["build_start", "set_plan", "qa_start", "reset_implementation"],
    };
    props.pendingState = {
      isSessionStarting: true,
      approvingTaskId: null,
      requestingChangesTaskId: null,
      resettingImplementationTaskId: props.task.id,
    };
    const view = render(<Card {...props} />);
    try {
      const startBuilder = view.getByRole("button", { name: "Start Builder" });
      expect(startBuilder.hasAttribute("disabled")).toBe(true);
      fireEvent.click(startBuilder);
      expect(props.onLaunch).not.toHaveBeenCalled();
      expect(
        view.getByRole("button", { name: "Open Planner session" }).hasAttribute("disabled"),
      ).toBe(false);
      fireEvent.click(view.getByRole("button", { name: "Open workflow actions menu" }));
      for (const name of ["Start Planner", "Request QA Review", "Reset Implementation"])
        expect(view.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
      fireEvent.click(view.getByRole("button", { name: "Reset Implementation" }));
      expect(props.onResetImplementation).not.toHaveBeenCalled();
      expect(props.onOpenDetails).not.toHaveBeenCalled();
      view.rerender(
        <Card
          {...props}
          pendingState={{
            ...props.pendingState,
            isSessionStarting: false,
            resettingImplementationTaskId: null,
          }}
        />,
      );
      fireEvent.click(view.getByRole("button", { name: "Start Builder" }));
      expect(props.onLaunch).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  test("preserves approval, QA feedback, and compact status badges", () => {
    const props = cardProps();
    props.task = createTaskCardFixture({
      status: "human_review",
      availableActions: ["human_approve", "human_request_changes"],
    });
    const view = render(<Card {...props} taskCardView="compact" />);
    try {
      expect(view.getByRole("button", { name: "Approve Task" })).toBeDefined();
      const rejectedTask = {
        ...props.task,
        status: "in_progress" as const,
        labels: ["hidden-label"],
        availableActions: ["build_start" as const],
        artifactSummary: {
          ...props.task.artifactSummary,
          qaReport: { present: true, updatedAt: undefined, verdict: "rejected" as const },
        },
      };
      view.rerender(<Card {...props} task={rejectedTask} taskCardView="compact" />);
      expect(view.getByText("QA Rejected")).toBeDefined();
      expect(view.getByRole("button", { name: "Address QA Feedbacks" })).toBeDefined();
      expect(view.queryByText("hidden-label")).toBeNull();
      expect(view.getByRole("button", { name: "Open QA session" })).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("repairs focus when the workflow chevron disappears and keeps a returning menu closed", () => {
    const props = cardProps();
    const view = render(<Card {...props} />);
    try {
      const trigger = view.getByRole("button", { name: "Open workflow actions menu" });
      act(() => trigger.focus());
      fireEvent.click(trigger);
      act(() => view.getByRole("button", { name: "Reset Implementation" }).focus());
      view.rerender(
        <Card {...props} task={{ ...props.task, availableActions: ["build_start"] }} />,
      );
      expect(view.queryByRole("button", { name: "Open workflow actions menu" })).toBeNull();
      expect(document.activeElement).toBe(view.getByRole("button", { name: "Start Builder" }));
      view.rerender(<Card {...props} />);
      expect(view.queryByRole("button", { name: "Reset Implementation" })).toBeNull();
    } finally {
      view.unmount();
    }
  });
});
