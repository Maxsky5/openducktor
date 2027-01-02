import { describe, expect, test } from "bun:test";
import type { BackgroundOperationStep } from "@openducktor/contracts";
import { backgroundFailureRecoveryAction } from "./background-operation-presentation";
import type { BackgroundAttempt } from "./background-operation-store";

const failedAttempt = (
  steps: readonly BackgroundOperationStep[],
  overrides: Partial<BackgroundAttempt> = {},
): BackgroundAttempt => ({
  id: "op-1",
  workspace: { workspaceId: "ws-1" },
  target: { kind: "chat", sessionId: "chat-1" },
  action: "Archive session",
  phase: "failed",
  progress: {
    operationId: "op-1",
    hostInstanceId: "host-1",
    workspace: { workspaceId: "ws-1" },
    target: { kind: "chat", sessionId: "chat-1" },
    revision: 2,
    phase: "failed",
    failure: {
      stage: "worktrees",
      code: "background_operation_failed",
      message: "Cleanup failed.",
      nextAction: "Check what changed before you try again.",
    },
    steps: [...steps],
  },
  ...overrides,
});

describe("backgroundFailureRecoveryAction", () => {
  test("selects finish_close for a failed task close after PR linking", () => {
    expect(
      backgroundFailureRecoveryAction(
        failedAttempt(
          [
            { id: "pr-link", label: "Link pull request", state: "completed", details: [] },
            { id: "task-close", label: "Close task", state: "not_run", details: [] },
          ],
          {
            action: "Link merged pull request",
            target: { kind: "task", taskId: "task-1" },
          },
        ),
      ),
    ).toEqual({ kind: "finish_close", label: "Finish closing task" });
  });

  test("selects archive_keep_worktree when session archive fails on worktrees or branches", () => {
    expect(
      backgroundFailureRecoveryAction(
        failedAttempt([
          { id: "session", label: "Close agent session", state: "completed", details: [] },
          { id: "worktrees", label: "Remove worktree", state: "failed", details: [] },
          { id: "branches", label: "Delete local branch", state: "not_run", details: [] },
          { id: "chat-archive", label: "Move to archived sessions", state: "not_run", details: [] },
        ]),
      ),
    ).toEqual({ kind: "archive_keep_worktree", label: "Archive and keep worktree" });
    expect(
      backgroundFailureRecoveryAction(
        failedAttempt([
          {
            id: "worktrees",
            label: "Remove worktree",
            state: "failed",
            details: [],
            resources: [{ kind: "worktree", value: "/worktrees/chat-1", state: "removed" }],
          },
          { id: "branches", label: "Delete local branch", state: "not_run", details: [] },
          { id: "chat-archive", label: "Move to archived sessions", state: "not_run", details: [] },
        ]),
      ),
    ).toEqual({ kind: "archive_keep_worktree", label: "Archive and keep branch" });
    expect(
      backgroundFailureRecoveryAction(
        failedAttempt([
          { id: "worktrees", label: "Remove worktree", state: "completed", details: [] },
          { id: "branches", label: "Delete local branch", state: "failed", details: [] },
          { id: "chat-archive", label: "Move to archived sessions", state: "not_run", details: [] },
        ]),
      ),
    ).toEqual({ kind: "archive_keep_worktree", label: "Archive and keep branch" });
  });

  test("offers to keep the session folder when its deletion failed", () => {
    expect(
      backgroundFailureRecoveryAction(
        failedAttempt([
          { id: "session-folder", label: "Delete session folder", state: "failed", details: [] },
          { id: "chat-archive", label: "Move to archived sessions", state: "not_run", details: [] },
        ]),
      ),
    ).toEqual({ kind: "archive_keep_worktree", label: "Archive and keep folder" });
  });

  test("returns null when archiving already completed, another step failed, or target is a task", () => {
    expect(
      backgroundFailureRecoveryAction(
        failedAttempt([
          { id: "worktrees", label: "Remove worktree", state: "failed", details: [] },
          {
            id: "chat-archive",
            label: "Move to archived sessions",
            state: "completed",
            details: [],
          },
        ]),
      ),
    ).toBeNull();
    expect(
      backgroundFailureRecoveryAction(
        failedAttempt([
          { id: "session", label: "Close agent session", state: "failed", details: [] },
          { id: "chat-archive", label: "Move to archived sessions", state: "not_run", details: [] },
        ]),
      ),
    ).toBeNull();
    expect(
      backgroundFailureRecoveryAction(
        failedAttempt(
          [{ id: "worktrees", label: "Remove worktrees", state: "failed", details: [] }],
          {
            action: "Close task",
            target: { kind: "task", taskId: "task-1" },
          },
        ),
      ),
    ).toBeNull();
  });
});
