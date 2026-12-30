import { createExistingPathsFilesystemTestDouble } from "../../../test-support/service-test-doubles";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import {
  createBuildStartGitPort,
  createBuildStartWorktreeFiles,
  extendGitPort,
} from "../../tasks/test-support/task-workflow-harness";
import { rollbackFailedTaskWorktree } from "./task-worktree-rollback";

const releaseClaims = (calls: unknown[]) => ({
  release: (input: { branchNames: readonly string[] }) =>
    Effect.sync(() => {
      calls.push({ type: "releaseBranchClaim", branchNames: input.branchNames });
    }),
});
const scope = { workspaceId: "repo", repoPath: "/repo" };

describe("rollbackFailedTaskWorktree", () => {
  test("runs every step after a failed step and lists each failure", async () => {
    const calls: unknown[] = [];
    const failingWorktreeFiles: MachineWorktreeFilePort = {
      ...createBuildStartWorktreeFiles(calls),
      removePathIfPresent(path) {
        return Effect.fail(
          new HostOperationError({
            operation: "test.removePathIfPresent",
            message: `cannot remove ${path}`,
          }),
        );
      },
    };
    const rollbackFailure = await Effect.runPromise(
      Effect.flip(
        rollbackFailedTaskWorktree(
          {
            branchClaims: releaseClaims(calls),
            filesystem: createExistingPathsFilesystemTestDouble(
              new Set(["/repo", "/worktrees/repo/task-1"]),
            ),
            worktreeFiles: failingWorktreeFiles,
            gitPort: extendGitPort(createBuildStartGitPort({ calls }), {
              deleteOwnedReference(repoPath, owned) {
                calls.push({ type: "deleteOwnedReference", repoPath, ...owned });
                return Effect.fail(
                  new HostOperationError({
                    operation: "test.deleteOwnedReference",
                    message: "cannot delete tracking ref",
                  }),
                );
              },
              deleteLocalBranch(repoPath, branch, force) {
                calls.push({ type: "deleteLocalBranch", repoPath, branch, force });
                return Effect.fail(
                  new HostOperationError({
                    operation: "test.deleteLocalBranch",
                    message: "cannot delete branch",
                  }),
                );
              },
            }),
          },
          scope,
          "/worktrees/repo/task-1",
          "odt/task-1",
          { ref: "refs/remotes/origin/odt/task-1", oid: "c0ffee" },
          "/worktrees/repo",
        ),
      ),
    );

    // Each step runs after an earlier step fails, and the error lists every failed step.
    expect(rollbackFailure).toMatchObject({
      _tag: "TaskWorktreeRollbackError",
      worktreePath: "/worktrees/repo/task-1",
      branch: "odt/task-1",
      message: [
        "Also failed to delete created upstream tracking ref refs/remotes/origin/odt/task-1: cannot delete tracking ref",
        "Also failed to remove worktree /worktrees/repo/task-1: git worktree removal left filesystem path cleanup incomplete for /worktrees/repo/task-1 (canonical cleanup path: /worktrees/repo/task-1): cannot remove /worktrees/repo/task-1",
        "Also failed to delete branch odt/task-1: cannot delete branch",
      ].join("\n"),
    });
    expect(rollbackFailure.cause).toHaveLength(3);
    // Git kept the branch, so the task keeps its claim.
    expect(calls).not.toContainEqual(expect.objectContaining({ type: "releaseBranchClaim" }));
  });

  test("releases the branch claim after it deletes the branch", async () => {
    const calls: unknown[] = [];
    await Effect.runPromise(
      rollbackFailedTaskWorktree(
        {
          branchClaims: releaseClaims(calls),
          filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo"])),
          gitPort: createBuildStartGitPort({ calls }),
          worktreeFiles: createBuildStartWorktreeFiles(calls),
        },
        scope,
        "/worktrees/repo/task-1",
        "odt/task-1",
        null,
        "/worktrees/repo",
      ),
    );
    expect(calls).toContainEqual({ type: "releaseBranchClaim", branchNames: ["odt/task-1"] });
  });
});
