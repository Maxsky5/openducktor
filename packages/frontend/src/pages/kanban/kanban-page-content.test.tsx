import {
  createKanbanColumnFixture,
  createTaskWorkflowActionsFixture,
} from "@/test-utils/shared-test-fixtures";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { describe, expect, mock, test } from "bun:test";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { withAnimationFrameTestDriver } from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { KanbanTaskActivityState } from "@openducktor/frontend-core/tasks/board/kanban-task-activity";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { KanbanPageContent as ProductionKanbanPageContent } from "./kanban-page-content";
import type { KanbanPageContentModel } from "./kanban-page-model-types";

const workflowActions = createTaskWorkflowActionsFixture();
const KanbanPageContent = (props: Parameters<typeof ProductionKanbanPageContent>[0]) => (
  <TaskWorkflowActionsContext value={workflowActions}>
    <ProductionKanbanPageContent {...props} />
  </TaskWorkflowActionsContext>
);

const visibleTask = createTaskCardFixture({
  id: "TASK-1",
  title: "Visible task",
  status: "in_progress",
});
const visibleTaskActivityState = new Map<string, KanbanTaskActivityState>([["TASK-1", "idle"]]);

const model: KanbanPageContentModel = {
  workspaceId: "repo",
  isLoadingTasks: false,
  isSwitchingWorkspace: false,
  emptyColumnDisplay: "show",
  taskCardView: "normal",
  showHorizontalScrollbars: false,
  columns: [createKanbanColumnFixture("open", [], { title: "Backlog" })],
  mixedBoard: null,
  hasLoadedTasks: false,
  filter: { isActive: false, onClear: () => {} },
  taskSessionsByTaskId: new Map(),
  historicalSessionsByTaskId: new Map(),
  mergedTargetByTaskId: new Map(),
  autoCloseFailureByTaskId: new Map(),
  activeTaskSessionContextByTaskId: new Map(),
  taskActivityStateByTaskId: new Map(),
  onOpenDetails: () => {},
};

describe("KanbanPageContent", () => {
  for (const taskCardView of ["normal", "compact"] as const) {
    for (const name of ["Copy task ID", "PR #110", "GitHub #42"]) {
      test(`keeps ${name} focused when a ${taskCardView} card moves lanes`, () => {
        const task = createTaskCardFixture({
          id: "moving-task",
          status: "ready_for_dev",
          availableActions: ["build_start"],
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
          sourceIssue: {
            providerId: "github",
            scope: "openai/openducktor",
            sourceId: "42",
            number: "42",
            url: "https://github.com/openai/openducktor/issues/42",
          },
        });
        const movingModel: KanbanPageContentModel = {
          ...model,
          taskCardView,
          columns: [
            createKanbanColumnFixture("ready_for_dev", [task], { title: "Ready for Dev" }),
            createKanbanColumnFixture("in_progress", [], { title: "In progress" }),
          ],
          taskActivityStateByTaskId: new Map([[task.id, "idle"]]),
        };
        const view = render(<KanbanPageContent model={movingModel} />);
        try {
          act(() => view.getByRole("button", { name }).focus());
          view.rerender(
            <KanbanPageContent
              model={{
                ...movingModel,
                columns: [
                  { ...movingModel.columns[0]!, tasks: [] },
                  { ...movingModel.columns[1]!, tasks: [{ ...task, status: "in_progress" }] },
                ],
              }}
            />,
          );
          expect(document.activeElement).toBe(view.getByRole("button", { name }));
        } finally {
          view.unmount();
        }
      });
    }
  }

  test("repairs focus when scrolling unmounts a focused virtual card without a board render", async () => {
    await withAnimationFrameTestDriver(async (frames) => {
      const tasks = Array.from({ length: 40 }, (_, index) =>
        createTaskCardFixture({
          id: `scroll-${index}`,
          availableActions: index === 0 ? ["build_start"] : [],
        }),
      );
      const view = render(
        <KanbanPageContent
          model={{
            ...model,
            columns: [createKanbanColumnFixture("open", tasks, { title: "Backlog" })],
            taskActivityStateByTaskId: new Map(tasks.map((task) => [task.id, "idle"])),
          }}
        />,
      );
      try {
        let laneTop = 0;
        const lane = view.getByRole("region", { name: "Backlog lane" });
        const viewport = lane.querySelector("div.flex-1")!;
        Object.defineProperty(viewport, "getBoundingClientRect", {
          configurable: true,
          value: () => new DOMRect(0, laneTop, 302, 8000),
        });
        await frames.flushFrame();
        act(() => view.getByRole("button", { name: "Start Builder" }).focus());
        laneTop = -7000;
        window.dispatchEvent(new Event("scroll"));
        await frames.flushFrame();
        expect(view.queryByRole("button", { name: "Start Builder" })).toBeNull();
        await waitFor(() => expect(document.activeElement === lane).toBe(true), { timeout: 500 });
      } finally {
        view.unmount();
      }
    });
  });
  test("transfers session focus with a task across lanes and leaves outside focus in place", () => {
    const task = createTaskCardFixture({
      id: "moving-task",
      status: "ready_for_dev",
      availableActions: ["build_start"],
    });
    const movingModel: KanbanPageContentModel = {
      ...model,
      columns: [
        createKanbanColumnFixture("ready_for_dev", [task], { title: "Ready for Dev" }),
        createKanbanColumnFixture("in_progress", [], { title: "In progress" }),
      ],
      historicalSessionsByTaskId: new Map([
        [
          task.id,
          [
            {
              runnerId: TEST_RUNNER_ID,
              externalSessionId: "planner",
              runtimeKind: "codex",
              workingDirectory: "/repo",
              role: "planner",
              startedAt: "2026-10-01T10:00:00Z",
              selectedModel: null,
            },
          ],
        ],
      ]),
      taskActivityStateByTaskId: new Map([[task.id, "idle"]]),
    };
    const view = render(
      <>
        <input aria-label="Outside board" />
        <KanbanPageContent model={movingModel} />
      </>,
    );
    try {
      act(() => view.getByRole("button", { name: "Open Planner session" }).focus());
      const destinationModel: KanbanPageContentModel = {
        ...movingModel,
        columns: [
          { ...movingModel.columns[0]!, tasks: [] },
          { ...movingModel.columns[1]!, tasks: [{ ...task, status: "in_progress" }] },
        ],
      };
      view.rerender(
        <>
          <input aria-label="Outside board" />
          <KanbanPageContent model={destinationModel} />
        </>,
      );
      expect(document.activeElement).toBe(
        view.getByRole("button", { name: "Open Planner session" }),
      );
      const outside = view.getByRole("textbox", { name: "Outside board" });
      act(() => outside.focus());
      view.rerender(
        <>
          <input aria-label="Outside board" />
          <KanbanPageContent model={movingModel} />
        </>,
      );
      expect(document.activeElement).toBe(outside);
    } finally {
      view.unmount();
    }
  });

  test("transfers focus to the destination lane when the moved card is offscreen", () => {
    const task = createTaskCardFixture({ id: "moving-task", availableActions: ["build_start"] });
    const nextTasks = Array.from({ length: 40 }, (_, index) =>
      createTaskCardFixture({ id: `other-${index}`, availableActions: [] }),
    );
    const movingModel: KanbanPageContentModel = {
      ...model,
      columns: [
        createKanbanColumnFixture("open", [task], { title: "Backlog" }),
        createKanbanColumnFixture("in_progress", nextTasks, { title: "In progress" }),
      ],
      taskActivityStateByTaskId: new Map([task, ...nextTasks].map((entry) => [entry.id, "idle"])),
    };
    const view = render(<KanbanPageContent model={movingModel} />);
    try {
      act(() => view.getByRole("button", { name: "Start Builder" }).focus());
      view.rerender(
        <KanbanPageContent
          model={{
            ...movingModel,
            columns: [
              { ...movingModel.columns[0]!, tasks: [] },
              {
                ...movingModel.columns[1]!,
                tasks: [...nextTasks, { ...task, status: "in_progress" }],
              },
            ],
          }}
        />,
      );
      expect(view.queryByRole("button", { name: "Start Builder" })).toBeNull();
      expect(document.activeElement).toBe(view.getByRole("region", { name: "In progress lane" }));
    } finally {
      view.unmount();
    }
  });
  test("keeps the horizontal scroll region stretched across the remaining page height", () => {
    const html = renderToStaticMarkup(createElement(KanbanPageContent, { model }));

    expect(html).toContain("flex-1");
    expect(html).toContain("w-full");
    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("overflow-y-visible");
    expect(html).toContain("min-h-full");
    expect(html).toContain("hide-scrollbar");
  });

  test("starts the board of a new workspace at its first lane", () => {
    const view = render(<KanbanPageContent model={model} />);
    const scroller = (): HTMLElement => {
      const element = view.container.querySelector<HTMLElement>(".overflow-x-auto");
      if (!element) throw new Error("Expected the board scroller.");
      return element;
    };
    // The lanes scroll inside the scroller, with their positioned screen reader text.
    expect(scroller().classList.contains("relative")).toBe(true);
    scroller().scrollLeft = 600;
    view.rerender(<KanbanPageContent model={{ ...model, isLoadingTasks: true }} />);
    expect(scroller().scrollLeft).toBe(600);

    view.rerender(<KanbanPageContent model={{ ...model, workspaceId: "other-repo" }} />);

    expect(scroller().scrollLeft).toBe(0);
  });

  test("omits scrollbar hiding when horizontal scrollbars should be visible", () => {
    const html = renderToStaticMarkup(
      createElement(KanbanPageContent, {
        model: {
          ...model,
          showHorizontalScrollbars: true,
        },
      }),
    );

    expect(html).toContain("overflow-x-auto");
    expect(html).not.toContain("hide-scrollbar");
  });

  test("omits scrollbar hiding while horizontal scrollbar visibility is unresolved", () => {
    const html = renderToStaticMarkup(
      createElement(KanbanPageContent, {
        model: {
          ...model,
          showHorizontalScrollbars: null,
        },
      }),
    );

    expect(html).toContain("overflow-x-auto");
    expect(html).not.toContain("hide-scrollbar");
  });

  test("shows an actionable read error instead of a blocking loader", () => {
    const view = render(
      <KanbanPageContent
        model={{
          ...model,
          isLoadingTasks: true,
          loadError: "Workflow catalog is invalid. Restart the host, then refresh tasks.",
        }}
      />,
    );
    try {
      expect(view.getByRole("alert").textContent).toContain("Restart the host");
      expect(view.queryByTestId("kanban-loading-overlay")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("renders a blocking board loader while the initial task load is in progress", () => {
    const html = renderToStaticMarkup(
      createElement(KanbanPageContent, {
        model: {
          ...model,
          isLoadingTasks: true,
        },
      }),
    );

    expect(html).toContain('data-testid="kanban-loading-overlay"');
    expect(html.match(/data-testid="kanban-loading-lane"/g)?.length).toBe(4);
    expect(html).toContain('data-slot="skeleton"');
    expect(html).not.toContain('data-testid="kanban-refresh-indicator"');
  });

  test("does not render a refresh indicator when tasks are already visible", () => {
    const html = renderToStaticMarkup(
      createElement(KanbanPageContent, {
        model: {
          ...model,
          isLoadingTasks: true,
          hasLoadedTasks: true,
          columns: [createKanbanColumnFixture("open", [visibleTask], { title: "Backlog" })],
          taskActivityStateByTaskId: visibleTaskActivityState,
        },
      }),
    );

    expect(html).not.toContain('data-testid="kanban-refresh-indicator"');
    expect(html).not.toContain("Refreshing tasks...");
    expect(html).not.toContain('data-testid="kanban-loading-overlay"');
  });

  test("shows empty columns when the display mode is show", () => {
    const html = renderToStaticMarkup(createElement(KanbanPageContent, { model }));

    expect(html).toContain("Backlog");
    expect(html).not.toContain("Backlog column is empty and collapsed");
  });

  test("hides empty columns when the display mode is hidden", () => {
    const html = renderToStaticMarkup(
      createElement(KanbanPageContent, {
        model: {
          ...model,
          emptyColumnDisplay: "hidden",
        },
      }),
    );

    expect(html).not.toContain("Backlog");
    expect(html).not.toContain("Backlog column is empty and collapsed");
  });

  test("does not leave the board blank when empty columns are hidden and there are no tasks", () => {
    const view = render(
      <KanbanPageContent
        model={{
          ...model,
          emptyColumnDisplay: "hidden",
          columns: [
            createKanbanColumnFixture("open", [], { title: "Backlog" }),
            createKanbanColumnFixture("in_progress", [], { title: "In progress" }),
          ],
        }}
      />,
    );
    try {
      const board = view.getByRole("region", { name: "Kanban board" });
      expect(board.textContent?.trim()).not.toBe("");
    } finally {
      view.unmount();
    }
  });

  test("offers New task and Kanban settings actions in the empty-board state and respects task creation availability", () => {
    const onCreateTask = mock(() => {});
    const onOpenKanbanSettings = mock(() => {});
    const emptyHiddenModel: KanbanPageContentModel = {
      ...model,
      emptyColumnDisplay: "hidden",
      columns: [
        createKanbanColumnFixture("open", [], { title: "Backlog" }),
        createKanbanColumnFixture("in_progress", [], { title: "In progress" }),
      ],
      onCreateTask,
      isTaskCreationDisabled: false,
      onOpenKanbanSettings,
    };
    const view = render(<KanbanPageContent model={emptyHiddenModel} />);
    try {
      expect(view.getByRole("heading", { name: "No tasks to show" })).toBeDefined();
      const newTaskButton = view.getByRole("button", { name: "New task" });
      const settingsButton = view.getByRole("button", { name: "Kanban settings" });
      expect(newTaskButton.hasAttribute("disabled")).toBe(false);

      fireEvent.click(newTaskButton);
      fireEvent.click(settingsButton);

      expect(onCreateTask).toHaveBeenCalledTimes(1);
      expect(onOpenKanbanSettings).toHaveBeenCalledTimes(1);

      view.rerender(
        <KanbanPageContent model={{ ...emptyHiddenModel, isTaskCreationDisabled: true }} />,
      );
      expect(view.getByRole("button", { name: "New task" }).hasAttribute("disabled")).toBe(true);
    } finally {
      view.unmount();
    }
  });

  test("keeps empty columns hidden without showing the empty-board state when another column has tasks", () => {
    const view = render(
      <KanbanPageContent
        model={{
          ...model,
          emptyColumnDisplay: "hidden",
          columns: [
            createKanbanColumnFixture("open", [], { title: "Backlog" }),
            createKanbanColumnFixture("in_progress", [visibleTask], { title: "In progress" }),
          ],
          taskActivityStateByTaskId: visibleTaskActivityState,
        }}
      />,
    );
    try {
      expect(view.queryByText("Backlog")).toBeNull();
      expect(view.queryByText("No tasks to show")).toBeNull();
      expect(view.getByText("In progress")).toBeDefined();
      expect(view.getByText("Visible task")).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("does not show the empty-board state while loading, on load error, or when filters hide tasks", () => {
    const emptyHiddenModel: KanbanPageContentModel = {
      ...model,
      emptyColumnDisplay: "hidden",
      columns: [createKanbanColumnFixture("open", [], { title: "Backlog" })],
    };
    for (const override of [
      { isLoadingTasks: true, hasLoadedTasks: false },
      { loadError: "Workflow catalog is invalid." },
      { filter: { isActive: true, onClear: () => {} } },
    ]) {
      const html = renderToStaticMarkup(
        createElement(KanbanPageContent, {
          model: { ...emptyHiddenModel, ...override },
        }),
      );
      expect(html).not.toContain("No tasks to show");
    }
  });

  test("collapses empty columns without collapsing populated columns", () => {
    const view = render(
      <KanbanPageContent
        model={{
          ...model,
          emptyColumnDisplay: "collapsed",
          columns: [
            ...model.columns,
            createKanbanColumnFixture("in_progress", [visibleTask], { title: "In progress" }),
          ],
          taskActivityStateByTaskId: visibleTaskActivityState,
        }}
      />,
    );
    try {
      const backlog = view.getByRole("button", { name: "Backlog column is empty and collapsed" });
      expect(backlog.getAttribute("type")).toBe("button");
      expect(backlog.hasAttribute("title")).toBe(false);
      expect(backlog.querySelector(".bg-faint-45")).not.toBeNull();
      expect(view.getByText("In progress")).toBeDefined();
      expect(view.getByText("Visible task")).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("passes compact task card view through to populated columns", () => {
    const html = renderToStaticMarkup(
      createElement(KanbanPageContent, {
        model: {
          ...model,
          taskCardView: "compact",
          columns: [
            createKanbanColumnFixture("in_progress", [visibleTask], { title: "In progress" }),
          ],
          taskActivityStateByTaskId: visibleTaskActivityState,
        },
      }),
    );

    expect(html).toContain('aria-label="Copy task ID"');
    expect(html).not.toContain(">TASK-1<");
    expect(html).toContain("rounded-lg shadow-none");
  });

  test("announces the no-match message over the mounted lanes and clears the filters from it", () => {
    const onClear = mock(() => {});
    const inactiveModel = { ...model, hasLoadedTasks: true };
    const view = render(<KanbanPageContent model={inactiveModel} />);
    try {
      const status = view.getByRole("status");
      const lane = view.getByRole("region", { name: "Backlog lane" });
      expect(status.textContent).toBe("");
      expect(lane.closest("[inert]")).toBeNull();

      view.rerender(
        <KanbanPageContent model={{ ...inactiveModel, filter: { isActive: true, onClear } }} />,
      );

      expect(view.getByRole("status")).toBe(status);
      expect(status.textContent).toBe("No tasks match your search or filters");
      expect(lane.isConnected).toBe(true);
      expect(lane.closest("[inert]")).toBeNull();
      expect(lane.closest(".invisible")).toBeNull();

      fireEvent.click(view.getByRole("button", { name: "Clear filters" }));

      expect(onClear).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(view.getByRole("region", { name: "Kanban board" }));
    } finally {
      view.unmount();
    }
  });

  test("shows the no-match message, not the loader, when a refresh runs and no loaded task matches", () => {
    const html = renderToStaticMarkup(
      createElement(KanbanPageContent, {
        model: {
          ...model,
          isLoadingTasks: true,
          hasLoadedTasks: true,
          filter: { isActive: true, onClear: () => {} },
        },
      }),
    );

    expect(html).not.toContain('data-testid="kanban-loading-overlay"');
    expect(html).toContain("No tasks match your search or filters");
  });

  test("shows the lanes without the no-match message when no filter is active", () => {
    const html = renderToStaticMarkup(
      createElement(KanbanPageContent, { model: { ...model, hasLoadedTasks: true } }),
    );

    expect(html).not.toContain("No tasks match your search or filters");
    expect(html).toContain("Backlog");
  });

  test("shows the no-match message when the board loaded no task and a filter is active", () => {
    const html = renderToStaticMarkup(
      createElement(KanbanPageContent, {
        model: {
          ...model,
          emptyColumnDisplay: "hidden",
          filter: { isActive: true, onClear: () => {} },
        },
      }),
    );

    expect(html).toContain("No tasks match your search or filters");
    expect(html).toContain("Clear filters");
  });
});
