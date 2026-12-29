import { QueryProvider } from "@/test-utils/query-provider";
import {
  createKanbanColumnFixture,
  createTaskWorkflowActionsFixture,
} from "@/test-utils/shared-test-fixtures";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { act, type ComponentProps } from "react";
import { MemoryRouter } from "react-router";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { TooltipProvider } from "@/components/ui/tooltip";
import { withAnimationFrameTestDriver } from "@openducktor/frontend-core/test-support/animation-frame-test-driver";
import { KanbanColumn } from "./kanban-column";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const noop = (): void => {};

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
      const firstTask = tasks[0]!;
      const props: ComponentProps<typeof KanbanColumn> = {
        column: createKanbanColumnFixture("ready_for_dev", tasks, { title: "Ready for Dev" }),
        taskSessionsByTaskId: new Map(),
        historicalSessionsByTaskId: new Map(),
        mergedTargetByTaskId: new Map(),
        autoCloseFailureByTaskId: new Map(),
        activeTaskSessionContextByTaskId: new Map(),
        taskActivityStateByTaskId: new Map(tasks.map((task) => [task.id, "idle"])),
        onOpenDetails: noop,
      };
      const view = render(
        <MemoryRouter>
          <QueryProvider>
            <TooltipProvider>
              <TaskWorkflowActionsContext value={createTaskWorkflowActionsFixture()}>
                <KanbanColumn {...props} />
              </TaskWorkflowActionsContext>
            </TooltipProvider>
          </QueryProvider>
        </MemoryRouter>,
      );
      try {
        const wrapper = view.container.querySelector(
          `article[data-kanban-task-id="${firstTask.id}"]`,
        )!.parentElement!;
        let measuredHeight = 200;
        Object.defineProperty(wrapper, "getBoundingClientRect", {
          configurable: true,
          value: () => new DOMRect(0, 0, 302, measuredHeight),
        });
        const totalHeight = () =>
          Number.parseFloat(
            view.container.querySelector<HTMLElement>("div[style*='min-height']")!.style.minHeight,
          );
        const normalEstimate = 40 * 156 + 39 * 12;
        await frames.flushFrame();
        expect(totalHeight()).toBe(normalEstimate + 44);
        measuredHeight = 240;
        const historicalSessionsByTaskId: ComponentProps<
          typeof KanbanColumn
        >["historicalSessionsByTaskId"] = new Map([
          [
            firstTask.id,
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
        await act(async () =>
          view.rerender(
            <MemoryRouter>
              <QueryProvider>
                <TooltipProvider>
                  <TaskWorkflowActionsContext value={createTaskWorkflowActionsFixture()}>
                    <KanbanColumn
                      {...props}
                      historicalSessionsByTaskId={historicalSessionsByTaskId}
                    />
                  </TaskWorkflowActionsContext>
                </TooltipProvider>
              </QueryProvider>
            </MemoryRouter>,
          ),
        );
        await frames.flushFrame();
        expect(totalHeight()).toBe(normalEstimate + 84);
        measuredHeight = 120;
        await act(async () =>
          view.rerender(
            <MemoryRouter>
              <QueryProvider>
                <TooltipProvider>
                  <TaskWorkflowActionsContext value={createTaskWorkflowActionsFixture()}>
                    <KanbanColumn
                      {...props}
                      taskCardView="compact"
                      historicalSessionsByTaskId={historicalSessionsByTaskId}
                    />
                  </TaskWorkflowActionsContext>
                </TooltipProvider>
              </QueryProvider>
            </MemoryRouter>,
          ),
        );
        await frames.flushFrame();
        expect(totalHeight()).toBe(40 * 116 + 39 * 12 + 4);
      } finally {
        view.unmount();
      }
    });
  });
});
