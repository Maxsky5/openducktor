import { worktreeOwnersRead } from "@openducktor/frontend-core/test-support/worktree-owners-read";
import { describe, expect, test } from "bun:test";
import { render, screen } from "@testing-library/react";
import { TaskResetConfirmDialog } from "./task-reset-confirm-dialog";
import type { TaskConfirmImpact } from "@openducktor/frontend-core/tasks/details/task-confirm-dialog-types";

const renderDialog = (impact: Partial<TaskConfirmImpact>) =>
  render(
    <TaskResetConfirmDialog
      open
      onOpenChange={() => {}}
      onCancel={() => {}}
      onConfirm={() => {}}
      task={{ id: "TASK-123", title: "Fix login" }}
      impact={{
        isLoading: false,
        managedWorktreeCount: 0,
        leftoverFileCount: 0,
        terminalCount: 0,
        worktreeOwners: worktreeOwnersRead(),
        activeSessionCount: 0,
        activeSessionCountError: null,
        error: null,
        ...impact,
      }}
      operation={{ isPending: false, error: null }}
    />,
  );

describe("TaskResetConfirmDialog", () => {
  test("explains the full destructive reset scope", () => {
    renderDialog({ managedWorktreeCount: 2, terminalCount: 2, activeSessionCount: 1 });

    expect(screen.getByRole("heading", { name: "Reset task" })).toBeDefined();
    expect(screen.getByText(/Move this task back to the start of its workflow/i)).toBeDefined();
    expect(screen.getByText(/all task artifacts/i)).toBeDefined();
    expect(screen.getByText(/Remove all task sessions/i)).toBeDefined();
    expect(screen.getByText(/pull request and merge links/i)).toBeDefined();
    expect(screen.getByText(/2 linked worktrees/i)).toBeDefined();
    expect(screen.getByText(/Close 2 terminals/i)).toBeDefined();
    expect(screen.getByText("Stop 1 running agent session")).toBeDefined();
  });

  test("hides submit while cleanup impact is loading", () => {
    renderDialog({ isLoading: true });

    expect(screen.getByRole("status")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Reset task" })).toBeNull();
  });

  test("shows the preview failure and keeps confirm disabled while it is unresolved", () => {
    renderDialog({ activeSessionCount: null, activeSessionCountError: "host unavailable" });

    expect(screen.getByText(/Could not check running sessions: host unavailable/)).toBeDefined();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Reset task" }).disabled).toBe(
      true,
    );
  });
});
