import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import {
  createAgentSessionRecord,
  createBuildSettingsConfig,
  createDirectMergeGitPort,
} from "../test-support/task-workflow-harness";
import { appendTaskCleanupProgress } from "./task-cleanup-progress";
import { collectResetWorktreePaths } from "./task-cleanup-worktree-paths";

describe("task cleanup support", () => {
  test("reports worktree reset cleanup progress with the narrow operation label", () => {
    const error = appendTaskCleanupProgress(new Error("delete branch failed"), {
      operation: "worktree_reset",
      removedWorktrees: ["/worktrees/repo/task-1"],
      deletedBranches: [],
    });

    expect(error).toBeInstanceOf(HostOperationError);
    if (!(error instanceof HostOperationError)) throw error;
    expect(error.operation).toBe("worktree_reset.cleanup");
    expect(error.message).toContain(
      "Worktree reset cleanup already removed worktrees: /worktrees/repo/task-1.",
    );
    expect(error.message).toContain("Retry the worktree reset to finish cleanup safely.");
  });

  test("keeps legacy implementation worktrees as reset cleanup targets without a canonical worktree", async () => {
    const legacyWorktree = "/legacy/repo/task-1";
    const worktreePaths = await Effect.runPromise(
      collectResetWorktreePaths(
        {
          gitPort: createDirectMergeGitPort({ calls: [] }),
          settingsConfig: createBuildSettingsConfig(new Set(["/repo", legacyWorktree])),
        },
        "/repo",
        "/worktrees/repo",
        "task-1",
        [createAgentSessionRecord({ workingDirectory: legacyWorktree })],
        new Set(["build", "qa"]),
        "reset implementation",
      ),
    );

    expect(worktreePaths).toEqual([legacyWorktree]);
  });
});
