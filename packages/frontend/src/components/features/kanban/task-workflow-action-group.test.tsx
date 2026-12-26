import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type LeadingTaskAction, TaskWorkflowActionGroup } from "./task-workflow-action-group";

const noop = (): void => {};

/** Renders a group with one primary action and returns the classes of its two controls. */
const renderGroup = ({
  primary,
  secondary = ["reset_implementation"],
  surface,
  leadingAction,
  menuClassName,
}: {
  primary: string | null;
  secondary?: string[];
  surface: "board" | "details";
  leadingAction?: LeadingTaskAction;
  menuClassName?: string;
}) => {
  const rendered = render(
    createElement(
      TooltipProvider,
      null,
      createElement(TaskWorkflowActionGroup, {
        task: createTaskCardFixture(),
        onAction: noop,
        actions: {
          primaryAction: primary,
          secondaryActions: secondary,
          allActions: primary ? [primary, ...secondary] : secondary,
        },
        size: "sm",
        surface,
        leadingAction,
        menuClassName,
      }),
    ),
  );
  const primaryButton = rendered.container.querySelector('button[data-slot="button"]');
  const menu = rendered.container.querySelector('button[aria-haspopup="dialog"]');
  const result = {
    primary: primaryButton?.className ?? "",
    menu: menu?.className ?? "",
    hasMenu: menu !== null,
  };
  rendered.unmount();
  return result;
};

describe("TaskWorkflowActionGroup on a board card", () => {
  test("joins the menu to the next step as one board action split button", () => {
    const { primary, menu } = renderGroup({ primary: "build_start", surface: "board" });
    expect(primary).toContain("bg-board-action");
    expect(primary).toContain("rounded-r-none");
    expect(menu).toContain("bg-board-action");
    expect(menu).toContain("rounded-l-none");
    expect(menu).toContain("border-l-(color:--split-divider)");
  });

  test("joins the menu to an optional step as one secondary split button", () => {
    const { primary, menu } = renderGroup({ primary: "human_request_changes", surface: "board" });
    expect(primary).toContain("bg-board-action-secondary");
    expect(primary).toContain("border-r-0");
    expect(menu).toContain("bg-board-action-secondary");
    expect(menu).toContain("rounded-l-none");
  });

  test("keeps the menu apart from a destructive action", () => {
    const group = renderGroup({
      primary: "reset_implementation",
      secondary: ["build_start"],
      surface: "board",
    });
    expect(group.primary).not.toContain("rounded-r-none");
    expect(group.menu).toContain("bg-board-action-secondary");
    expect(group.menu).not.toContain("rounded-l-none");
  });

  test("joins the menu to a leading session chip in the colors of the chip", () => {
    const { primary, menu } = renderGroup({
      primary: null,
      surface: "board",
      leadingAction: {
        title: "Open Diagnoser",
        content: "Diagnoser Running",
        variant: "boardSecondary",
        onSelect: noop,
      },
      menuClassName: "bg-attention [--split-divider:var(--attention-divider)]",
    });

    expect(primary).toContain("border");
    expect(primary).toContain("rounded-r-none");
    expect(menu).toContain("bg-attention");
    expect(menu).toContain("rounded-l-none");
    expect(menu).toContain("border-l-(color:--split-divider)");
  });

  test("keeps the menu apart from a warning leading action", () => {
    const { primary, menu } = renderGroup({
      primary: null,
      surface: "board",
      leadingAction: {
        title: "Close Task",
        content: "Close Task",
        variant: "warning",
        onSelect: noop,
      },
    });

    expect(primary).not.toContain("rounded-r-none");
    expect(menu).toContain("bg-board-action-secondary");
    expect(menu).not.toContain("rounded-l-none");
  });

  test("joins nothing without a menu", () => {
    const { primary, hasMenu } = renderGroup({
      primary: "build_start",
      secondary: [],
      surface: "board",
    });
    expect(hasMenu).toBe(false);
    expect(primary).not.toContain("rounded-r-none");
  });
});

describe("TaskWorkflowActionGroup in the task details", () => {
  test("keeps the default action and an outline menu", () => {
    const { primary, menu } = renderGroup({ primary: "build_start", surface: "details" });
    expect(primary).toContain("bg-primary");
    expect(primary).not.toContain("rounded-r-none");
    expect(menu).toContain("h-9 shadow-sm");
    expect(menu).not.toContain("board-action");
  });

  test("keeps the menu apart from a leading session chip", () => {
    const { primary, menu } = renderGroup({
      primary: null,
      surface: "details",
      leadingAction: {
        title: "Open Builder",
        content: "Builder Running",
        variant: "boardSecondary",
        onSelect: noop,
      },
    });
    expect(primary).not.toContain("rounded-r-none");
    expect(menu).not.toContain("rounded-l-none");
  });
});

describe("TaskWorkflowActionGroup intent", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("names only the menu item that the pointer rests on, and nothing when the menu opens", () => {
    const onActionIntent = mock((_action: string) => {});
    const onExtraIntent = mock(() => {});
    render(
      createElement(
        TooltipProvider,
        null,
        createElement(TaskWorkflowActionGroup, {
          task: createTaskCardFixture(),
          onAction: noop,
          onActionIntent,
          actions: {
            primaryAction: "human_approve",
            secondaryActions: ["reset_implementation", "human_request_changes"],
            allActions: ["human_approve", "reset_implementation", "human_request_changes"],
          },
          extraMenuActions: [
            {
              id: "delete-task",
              label: "Delete Task",
              icon: createElement("span"),
              onSelect: noop,
              onIntent: onExtraIntent,
            },
          ],
        }),
      ),
    );
    const more = screen.getByRole("button", { name: "More" });
    fireEvent.click(more);
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(onActionIntent).not.toHaveBeenCalled();
    expect(onExtraIntent).not.toHaveBeenCalled();

    const items = within(screen.getByRole("dialog")).getAllByRole("button");
    for (const item of items) {
      fireEvent.pointerEnter(item);
      jest.advanceTimersByTime(20);
      fireEvent.pointerLeave(item);
    }
    jest.advanceTimersByTime(1000);
    expect(onActionIntent).not.toHaveBeenCalled();
    expect(onExtraIntent).not.toHaveBeenCalled();

    fireEvent.pointerEnter(within(screen.getByRole("dialog")).getByText("Delete Task"));
    jest.advanceTimersByTime(50);
    expect(onExtraIntent).toHaveBeenCalledTimes(1);
    expect(onActionIntent).not.toHaveBeenCalled();
  });
});
