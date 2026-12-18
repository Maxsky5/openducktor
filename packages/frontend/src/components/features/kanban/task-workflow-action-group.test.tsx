import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TaskWorkflowActionGroup } from "./task-workflow-action-group";

const noop = (): void => {};

/** Renders a group with one primary action and returns the classes of its two controls. */
const renderGroup = ({
  primary,
  secondary = ["reset_implementation"],
  surface,
  hasActiveSession = false,
  menuClassName,
}: {
  primary: string;
  secondary?: string[];
  surface: "board" | "details";
  hasActiveSession?: boolean;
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
          allActions: [primary, ...secondary],
        },
        size: "sm",
        surface,
        hasActiveSession,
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

  test("joins the menu to a session chip in the colors of the chip", () => {
    const { primary, menu } = renderGroup({
      primary: "build_start",
      surface: "board",
      hasActiveSession: true,
      menuClassName: "bg-attention [--split-divider:var(--attention-divider)]",
    });
    expect(primary).toContain("rounded-r-none");
    expect(menu).toContain("bg-attention");
    expect(menu).toContain("rounded-l-none");
    expect(menu).toContain("border-l-(color:--split-divider)");
  });

  test("joins the menu to a leading session chip when no workflow action is primary", () => {
    const rendered = render(
      createElement(
        TooltipProvider,
        null,
        createElement(TaskWorkflowActionGroup, {
          task: createTaskCardFixture(),
          onAction: noop,
          actions: {
            primaryAction: null,
            secondaryActions: ["reset_implementation"],
            allActions: ["reset_implementation"],
          },
          leadingSessionAction: {
            title: "Open Diagnoser",
            content: "Diagnoser Running",
            onSelect: noop,
          },
          size: "sm",
          surface: "board",
          hasActiveSession: true,
          menuClassName: "bg-running-chip [--split-divider:var(--running-chip-divider)]",
        }),
      ),
    );
    const primary = rendered.container.querySelector('button[data-slot="button"]')?.className ?? "";
    const menu =
      rendered.container.querySelector('button[aria-haspopup="dialog"]')?.className ?? "";
    rendered.unmount();

    expect(primary).toContain("border");
    expect(primary).toContain("rounded-r-none");
    expect(menu).toContain("bg-running-chip");
    expect(menu).toContain("rounded-l-none");
    expect(menu).toContain("border-l-(color:--split-divider)");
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

  test("keeps the menu apart from the action of an active session", () => {
    const { primary, menu } = renderGroup({
      primary: "build_start",
      surface: "details",
      hasActiveSession: true,
    });
    expect(primary).not.toContain("rounded-r-none");
    expect(menu).not.toContain("rounded-l-none");
  });
});
