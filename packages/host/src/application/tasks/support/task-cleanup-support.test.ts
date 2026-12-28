import { describe, expect, test } from "bun:test";
import { HostOperationError } from "../../../effect/host-errors";
import { appendTaskCleanupProgress } from "./task-cleanup-progress";

describe("task cleanup support", () => {
  test("reports worktree reset cleanup progress with the narrow operation label", () => {
    const error = appendTaskCleanupProgress(new Error("delete branch failed"), {
      operation: "worktree_reset",
      removedWorktrees: ["/worktrees/repo/task-1"],
      deletedBranches: [],
      completedSteps: [],
    });

    expect(error).toBeInstanceOf(HostOperationError);
    if (!(error instanceof HostOperationError)) throw error;
    expect(error.operation).toBe("worktree_reset.cleanup");
    expect(error.message).toContain("Already removed worktrees: /worktrees/repo/task-1.");
    expect(error.message).toContain("Reset the worktree again to finish.");
  });
});
