import {
  createExistingPathsFilesystemTestDouble,
  createWorktreeFilePortTestDouble,
} from "../../../test-support/service-test-doubles";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import {
  createAgentSessionRecord,
  createDirectMergeGitPort,
} from "../test-support/task-workflow-harness";
import { appendTaskCleanupProgress } from "./task-cleanup-progress";
import { collectManagedTaskWorktreePaths } from "../../runner-steps/tasks/task-cleanup-machine-paths";
import { cleanupSessionDirectories } from "./task-cleanup-roles";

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
    expect(error.message).toContain("Already removed worktrees: /worktrees/repo/task-1.");
    expect(error.message).toContain("Reset the worktree again to finish.");
  });

  test("keeps legacy implementation worktrees as reset cleanup targets without a canonical worktree", async () => {
    const legacyWorktree = "/legacy/repo/task-1";
    const worktreePaths = await Effect.runPromise(
      collectManagedTaskWorktreePaths(
        {
          gitPort: createDirectMergeGitPort({ calls: [] }),
          filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo", legacyWorktree])),
          worktreeFiles: createWorktreeFilePortTestDouble({}),
        },
        "/repo",
        [
          {
            taskId: "task-1",
            taskWorktreePath: "/worktrees/repo/task-1",
            sessionDirectories: cleanupSessionDirectories(
              [createAgentSessionRecord({ workingDirectory: legacyWorktree })],
              new Set(["build", "qa"]),
            ),
          },
        ],
        "reset implementation",
      ),
    );

    expect(worktreePaths).toEqual([legacyWorktree]);
  });
});
