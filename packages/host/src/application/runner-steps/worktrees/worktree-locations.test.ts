import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { createWorkspaceCheckoutsTestDouble } from "../../../test-support/runner-store-test-doubles";
import {
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
} from "../../../test-support/service-test-doubles";
import { createTestWorktreeBases } from "../../../test-support/worktree-bases";
import { createWorktreeLocations } from "./worktree-locations";

/** The ports of the locations without the checkout records. */
const ports = {
  bases: createTestWorktreeBases({
    defaultWorktreeBasePath: (workspaceId) => `/config/worktrees/${workspaceId}`,
    resolveConfiguredPath: (path) => path.replace("~", "/home/dev"),
    join: (...parts) => parts.join("/"),
  }),
  git: createGitPortTestDouble({}),
  filesystem: createFilesystemPortTestDouble({}),
};

/** The locations of a runner with the checkout of workspace `custom`, which has an override. */
const locations = createWorktreeLocations({
  ...ports,
  checkouts: createWorkspaceCheckoutsTestDouble([
    { workspaceId: "custom", repoPath: "/repos/custom", worktreeBasePath: "~/worktrees" },
  ]),
});

describe("worktree locations of the runner", () => {
  test("puts the task worktree in the worktree base override of the checkout", async () => {
    expect(await Effect.runPromise(locations.requireTaskWorktree("custom", "task-1"))).toEqual({
      checkout: {
        workspaceId: "custom",
        repoPath: "/repos/custom",
        worktreeBasePath: "~/worktrees",
      },
      worktreeBase: "/home/dev/worktrees",
      worktreePath: "/home/dev/worktrees/task-1",
    });
  });

  test("uses the default worktree base of a workspace without a checkout record", async () => {
    expect(await Effect.runPromise(locations.taskWorktree("repo", "task-1"))).toEqual({
      checkout: null,
      worktreeBase: "/config/worktrees/repo",
      worktreePath: "/config/worktrees/repo/task-1",
    });
  });

  test.each(["", ".", "..", "../task-1", "nested/task-1", "c:task", "nested\\task-1"])(
    "refuses the task ID %p, which names no single folder",
    async (taskId) => {
      const error = await Effect.runPromise(
        Effect.flip(locations.requireTaskWorktree("repo", taskId)),
      );
      expect(error).toMatchObject({
        _tag: "HostValidationError",
        field: "taskId",
        message: "Task ID must name one worktree directory. Select a task and retry.",
      });
    },
  );
});
