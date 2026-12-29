import { expect, test } from "bun:test";
import { Effect } from "effect";
import { createExistingPathsFilesystemTestDouble } from "../../../test-support/service-test-doubles";
import {
  createBuildStartWorktreeFiles,
  createDirectMergeGitPort,
} from "../../tasks/test-support/task-workflow-harness";
import { collectCloseWorktreePaths } from "./task-cleanup-machine-paths";

test("refuses to close a task whose worktree resolves to the repository root", async () => {
  const close = collectCloseWorktreePaths(
    {
      gitPort: createDirectMergeGitPort({ calls: [], branches: {} }),
      filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo"])),
      worktreeFiles: createBuildStartWorktreeFiles([]),
    },
    "/repo",
    { taskId: "task-1", sessionDirectories: [] },
    Effect.succeed("/repo/"),
  );
  await expect(Effect.runPromise(close)).rejects.toThrow("resolves to the repository root");
});
