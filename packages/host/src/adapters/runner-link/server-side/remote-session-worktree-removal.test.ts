import { afterEach, describe, expect, test } from "bun:test";
import type { BackgroundOperationSnapshot } from "@openducktor/contracts";
import { RUNNER_PROVED_REMOVAL_CAPABILITY } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import {
  createBackgroundOperationProgress,
  CurrentBackgroundOperation,
} from "../../../application/operation-progress/background-operation-progress";
import { HostOperationError } from "../../../effect/host-errors";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { createGitPortTestDouble } from "../../../test-support/service-test-doubles";
import { createRemoteSessionWorktreeRemoval } from "./remote-session-worktree-removal";

const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const removal = {
  repoPath: "/repo",
  protectedBranch: "main",
  workingDirectory: "/worktrees/chat",
  worktreePath: "/worktrees/chat",
  branchName: "chat",
};

/** Runs a removal on a runner over `git`, and returns the steps of the server operation. */
const removeOnRunner = async (git: Parameters<typeof createGitPortTestDouble>[0]) => {
  const link = await openRunnerCoreLink({
    git: createGitPortTestDouble({
      getCurrentBranch: (directory) =>
        Effect.succeed({
          name: directory === "/repo" ? "main" : "chat",
          detached: false,
          revision: "abc",
        }),
      isRegisteredWorktree: () => Effect.succeed(true),
      removeWorktree: () => Effect.void,
      referenceExists: () => Effect.succeed(true),
      ...git,
    }),
  });
  links.push(link);
  const snapshots: BackgroundOperationSnapshot[] = [];
  const progress = createBackgroundOperationProgress(
    {
      operationId: "8e7c4f61-34a4-4d61-9a43-2a1fd8e15f10",
      hostInstanceId: "host",
      workspace: { workspaceId: "fairnest" },
      target: { kind: "chat", sessionId: "chat" },
    },
    (next) => {
      snapshots.push(next);
    },
  );
  progress.plan([
    { id: "worktrees", label: "Remove worktree" },
    { id: "branches", label: "Delete local branch" },
  ]);
  const exit = await Effect.runPromise(
    Effect.exit(
      createRemoteSessionWorktreeRemoval(link.runner, Effect.succeed(new Set()))
        .removeSessionWorktree(removal)
        .pipe(Effect.provideService(CurrentBackgroundOperation, progress)),
    ),
  );
  return { exit, steps: snapshots.at(-1)?.steps ?? [] };
};

describe("remote session worktree removal", () => {
  test("removes the worktree and its branch and applies its steps", async () => {
    const { exit, steps } = await removeOnRunner({
      deleteLocalBranch: () => Effect.void,
    });

    expect(exit._tag).toBe("Success");
    expect(steps).toEqual([
      expect.objectContaining({
        id: "worktrees",
        state: "completed",
        resources: [{ kind: "worktree", value: "/worktrees/chat", state: "removed" }],
      }),
      expect.objectContaining({ id: "branches", state: "completed" }),
    ]);
  });

  test("marks the step of a failed runner call as failed", async () => {
    const { exit, steps } = await removeOnRunner({
      deleteLocalBranch: () =>
        Effect.fail(new HostOperationError({ operation: "test", message: "Branch is locked" })),
    });

    expect(exit._tag).toBe("Failure");
    expect(steps[1]).toMatchObject({
      id: "branches",
      state: "failed",
      failure: { message: "Branch is locked" },
    });
  });

  test("reads no leftover from a runner that does not serve the read", async () => {
    const link = await openRunnerCoreLink({});
    links.push(link);

    const leftover = await Effect.runPromise(
      createRemoteSessionWorktreeRemoval(link.runner, Effect.succeed(new Set())).readLeftover({
        workspaceId: "fairnest",
        repoPath: "/repo",
        workingDirectory: "/worktrees/chat",
      }),
    );

    expect(leftover).toBeNull();
  });

  test("tells if the runner checks the last commit of a branch", async () => {
    const link = await openRunnerCoreLink({});
    links.push(link);
    const checks = (capabilities: string[]) =>
      Effect.runPromise(
        createRemoteSessionWorktreeRemoval(
          link.runner,
          Effect.succeed(new Set(capabilities)),
        ).checksProvedHead(),
      );

    expect(await checks([RUNNER_PROVED_REMOVAL_CAPABILITY])).toBe(true);
    expect(await checks([])).toBe(false);
  });
});
