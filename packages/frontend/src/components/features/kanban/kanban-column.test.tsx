import { QueryProvider } from "@/test-utils/query-provider";
import {
  createKanbanColumnFixture,
  createTaskWorkflowActionsFixture,
} from "@/test-utils/shared-test-fixtures";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { describe, expect, mock, spyOn, test } from "bun:test";
import { fireEvent, render } from "@testing-library/react";
import { act, type ComponentProps } from "react";
import { MemoryRouter } from "react-router";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { TooltipProvider } from "@/components/ui/tooltip";
import { withAnimationFrameTestDriver } from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runner-keys";
import {
  TEST_RUNNER_ID,
  testTwoRunnerWorkspace,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import type { RunnerSummary } from "@openducktor/contracts";
import * as cardFocus from "./use-kanban-card-focus";
import { KanbanColumn } from "./kanban-column";

type LaneProps = ComponentProps<typeof KanbanColumn>;

const laneProps = (tasks: LaneProps["column"]["tasks"]): LaneProps => ({
  column: createKanbanColumnFixture("ready_for_dev", tasks, { title: "Ready for Dev" }),
  taskSessionsByTaskId: new Map(),
  historicalSessionsByTaskId: new Map(),
  mergedTargetByTaskId: new Map(),
  autoCloseFailureByTaskId: new Map(),
  activeTaskSessionContextByTaskId: new Map(),
  taskActivityStateByTaskId: new Map(tasks.map((task) => [task.id, "idle"])),
  onOpenDetails: () => {},
});

const Lane = ({
  connection,
  workflowActions = createTaskWorkflowActionsFixture(),
  ...props
}: LaneProps &
  Pick<ComponentProps<typeof QueryProvider>, "connection"> & {
    workflowActions?: ReturnType<typeof createTaskWorkflowActionsFixture>;
  }) => (
  <MemoryRouter>
    <QueryProvider {...(connection ? { connection } : {})}>
      <TooltipProvider>
        <TaskWorkflowActionsContext value={workflowActions}>
          <KanbanColumn {...props} />
        </TaskWorkflowActionsContext>
      </TooltipProvider>
    </QueryProvider>
  </MemoryRouter>
);

/** Gives the first card a height, and reads the height of its long lane. */
const measureLane = (container: HTMLElement) => {
  const lane = {
    cardHeight: 200,
    totalHeight: () =>
      Number.parseFloat(
        container.querySelector<HTMLElement>("div[style*='min-height']")!.style.minHeight,
      ),
  };
  Object.defineProperty(
    container.querySelector("article")!.parentElement!,
    "getBoundingClientRect",
    { configurable: true, value: () => new DOMRect(0, 0, 302, lane.cardHeight) },
  );
  return lane;
};

/** A lane of a host with one runner. `addRunner` adds a second one. */
const renderRunnerLane = (taskCount: number, labels = ["desktop"]) => {
  const connection = createTestClientConnection();
  const { list, remote } = testTwoRunnerWorkspace();
  const [runner] = list.runners;
  const writeRunners = (runners: RunnerSummary[]) =>
    connection.queryClient.setQueryData(runnerQueryKeys.list, {
      ...list,
      revision: (list.revision += 1),
      runners,
    });
  const named = { ...runner!, displayName: "macbook" };
  writeRunners([named]);
  const addRunner = (status: RunnerSummary["status"] = "online") =>
    act(async () => {
      writeRunners([{ ...named, status }, remote]);
      // TanStack Query notifies its observers in the next task.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const tasks = Array.from({ length: taskCount }, (_, index) =>
    createTaskCardFixture({
      id: `runner-${index}`,
      status: "ready_for_dev",
      runnerId: TEST_RUNNER_ID,
      labels,
      availableActions: ["build_start"],
    }),
  );
  const { container } = render(<Lane {...laneProps(tasks)} connection={connection} />);
  return { container, addRunner };
};

describe("KanbanColumn", () => {
  test("remeasures mounted cards when session content and density change in a long lane", async () => {
    await withAnimationFrameTestDriver(async (frames) => {
      const tasks = Array.from({ length: 40 }, (_, index) =>
        createTaskCardFixture({
          id: `measurement-${index}`,
          status: "ready_for_dev",
          availableActions: ["build_start"],
        }),
      );
      const props = laneProps(tasks);
      const view = render(<Lane {...props} />);
      try {
        const lane = measureLane(view.container);
        const normalEstimate = 40 * 156 + 39 * 12;
        await frames.flushFrame();
        expect(lane.totalHeight()).toBe(normalEstimate + 44);
        lane.cardHeight = 240;
        const historicalSessionsByTaskId: LaneProps["historicalSessionsByTaskId"] = new Map([
          [
            tasks[0]!.id,
            [
              {
                externalSessionId: "planner",
                runtimeKind: "codex",
                runnerId: TEST_RUNNER_ID,
                workingDirectory: "/repo",
                role: "planner",
                startedAt: "2026-10-01T10:00:00Z",
                selectedModel: null,
              },
            ],
          ],
        ]);
        const withHistory = { ...props, historicalSessionsByTaskId };
        await act(async () => view.rerender(<Lane {...withHistory} />));
        await frames.flushFrame();
        expect(lane.totalHeight()).toBe(normalEstimate + 84);
        lane.cardHeight = 120;
        await act(async () => view.rerender(<Lane {...withHistory} taskCardView="compact" />));
        await frames.flushFrame();
        expect(lane.totalHeight()).toBe(40 * 100 + 39 * 12 + 20);
      } finally {
        view.unmount();
      }
    });
  });

  test("renders only the changed card after an update, and runs the latest actions", () => {
    const tasks = ["one", "two", "three"].map((id) =>
      createTaskCardFixture({
        id,
        status: "ready_for_dev",
        availableActions: ["build_start"],
        sourceIssue: {
          providerId: "github",
          scope: "openai/openducktor",
          sourceId: id,
          number: "812",
          url: "https://github.com/openai/openducktor/issues/812",
        },
      }),
    );
    // Each card render calls this hook once.
    const cardRender = spyOn(cardFocus, "useCardFocus");
    try {
      const props = laneProps(tasks);
      const view = render(<Lane {...props} />);
      expect(cardRender).toHaveBeenCalledTimes(3);
      const runAction = mock(() => {});
      // A new read of the board gives new objects with the same content.
      const nextTasks = tasks.map((task, index) => ({
        ...task,
        title: index === 1 ? "Changed" : task.title,
        sharedState: { ...task.sharedState },
        sourceIssue: { ...task.sourceIssue! },
      }));
      view.rerender(
        <Lane
          {...laneProps(nextTasks)}
          onOpenDetails={props.onOpenDetails}
          workflowActions={{ ...createTaskWorkflowActionsFixture(), runAction }}
        />,
      );
      expect(view.getByText("Changed")).toBeDefined();
      expect(cardRender).toHaveBeenCalledTimes(4);

      fireEvent.click(view.getAllByRole("button", { name: "Start Builder" })[0]!);
      expect(runAction).toHaveBeenCalledTimes(1);
    } finally {
      cardRender.mockRestore();
    }
  });

  test("names the runner before the labels only when there is a choice, and never its state", async () => {
    const { container, addRunner } = renderRunnerLane(1);
    const row = () => container.querySelector('[data-testid="kanban-task-label-row"]')!.textContent;
    expect(row()).toBe("desktop");

    await addRunner();
    expect(row()).toBe("macbookdesktop");
    const online = container.innerHTML;

    await addRunner("offline");
    expect(container.innerHTML).toBe(online);
  });

  test("hides labels to make room for the runner", async () => {
    const labels = Array.from({ length: 12 }, (_, index) => `label-${index}`);
    const { container, addRunner } = renderRunnerLane(1, labels);
    const hiddenCount = () =>
      Number(container.querySelector('[data-testid="kanban-task-label-overflow"]')!.textContent);
    const before = hiddenCount();

    await addRunner();
    expect(hiddenCount()).toBeGreaterThan(before);
  });

  test("remeasures the cards of a long lane when a second runner adds a line", async () => {
    await withAnimationFrameTestDriver(async (frames) => {
      const { container, addRunner } = renderRunnerLane(40);
      const lane = measureLane(container);
      await frames.flushFrame();
      const before = lane.totalHeight();
      lane.cardHeight = 226;
      await addRunner();
      await frames.flushFrame();
      expect(lane.totalHeight()).toBe(before + 26);
    });
  });
});
