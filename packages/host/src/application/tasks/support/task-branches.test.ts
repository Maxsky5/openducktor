import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { createGitPortTestDouble } from "../../../test-support/service-test-doubles";
import {
  createDirectMergeGitPort,
  createDirectMergeTaskWorktreeService,
  task,
} from "../test-support/task-workflow-harness";
import { requireTaskBranches, resolveTaskWorktreeStartPoint } from "./task-branches";

const worktreePath = "/worktrees/repo/task-1";
const target = { remote: "origin", branch: "main" };

const scope = {
  workspaceId: "repo",
  repoPath: "/repo",
};
const config = { defaultTargetBranch: target };
const branchInput = {
  ...scope,
  operationLabel: "direct_merge",
  config,
};

describe("requireTaskBranches", () => {
  test("loads source and target branches from the task worktree", async () => {
    const branches = await Effect.runPromise(
      requireTaskBranches(
        {
          gitPort: createDirectMergeGitPort({
            calls: [],
            currentBranches: { [worktreePath]: { name: "odt/task-1", detached: false } },
          }),
          taskWorktreeService: createDirectMergeTaskWorktreeService(worktreePath),
        },
        { ...branchInput, task: task() },
      ),
    );

    expect(branches).toEqual({ sourceBranch: "odt/task-1", targetBranch: "main" });
  });

  test.each([
    {
      path: null,
      currentBranch: { detached: true },
      message:
        "direct_merge requires a task worktree for task task-1. Start an agent session of the task first.",
    },
    {
      path: worktreePath,
      currentBranch: { detached: true },
      message: "direct_merge requires a task branch, but the task worktree is detached.",
    },
    {
      path: worktreePath,
      currentBranch: { name: " ", detached: false },
      message: "direct_merge requires a task branch name.",
    },
  ])(
    "rejects an unavailable task branch with $message",
    async ({ path, currentBranch, message }) => {
      await expect(
        Effect.runPromise(
          requireTaskBranches(
            {
              gitPort: createDirectMergeGitPort({
                calls: [],
                currentBranches: { [worktreePath]: currentBranch },
              }),
              taskWorktreeService: createDirectMergeTaskWorktreeService(path),
            },
            { ...branchInput, task: task() },
          ),
        ),
      ).rejects.toThrow(message);
    },
  );
});

describe("resolveTaskWorktreeStartPoint", () => {
  const gitPortWith = (references: string[]) =>
    createGitPortTestDouble({
      referenceExists: (_repoPath, reference) => Effect.succeed(references.includes(reference)),
    });

  test("uses a remote target branch ref that exists", async () => {
    const start = await Effect.runPromise(
      resolveTaskWorktreeStartPoint(gitPortWith(["refs/remotes/origin/main"]), config, {
        ...scope,
        task: task({ targetBranch: target }),
      }),
    );

    expect(start).toEqual({ reference: "refs/remotes/origin/main", upstreamRemote: "origin" });
  });

  test("uses a local-only target branch ref without requiring a remote", async () => {
    const start = await Effect.runPromise(
      resolveTaskWorktreeStartPoint(
        gitPortWith(["refs/heads/main"]),
        { defaultTargetBranch: { branch: "main" } },
        { ...scope, task: task() },
      ),
    );

    expect(start).toEqual({ reference: "refs/heads/main", upstreamRemote: null });
  });

  test("does not silently fall back to a local branch when a remote workspace default is missing", async () => {
    const failure = await Effect.runPromise(
      Effect.flip(
        resolveTaskWorktreeStartPoint(gitPortWith(["refs/heads/main", "main"]), config, {
          ...scope,
          task: task(),
        }),
      ),
    );

    expect(failure.message).toBe(
      "Target branch origin/main no longer exists on remote origin for repository /repo. Retry or select another target branch.",
    );
  });

  test("tells the user to retry or select another target when the explicit target is missing", async () => {
    const failure = await Effect.runPromise(
      Effect.flip(
        resolveTaskWorktreeStartPoint(gitPortWith(["refs/heads/main"]), config, {
          ...scope,
          task: task({ targetBranch: target }),
        }),
      ),
    );

    expect(failure.message).toBe(
      "Target branch origin/main no longer exists on remote origin for repository /repo. Retry or select another target branch.",
    );
  });
});
