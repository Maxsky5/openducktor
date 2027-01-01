import { expect, onTestFinished, test } from "bun:test";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { TaskWorktreeRestoreSource } from "@openducktor/contracts";
import { Effect } from "effect";
import { runnerFailure, readRunnerFailure } from "../../runners/runner-failure";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  createTaskBranchClaimsTestDouble,
  createTaskStoreTestDouble,
} from "../../../test-support/task-store-test-double";
import { serviceOnTestRunner } from "../../../test-support/test-runner";
import {
  createRunnerEnvironment,
  createTempDirectoryTracker,
  createTwoCloneFixture,
  runGit,
} from "../../git/test-support/worktree-target-fetch-fixture";
import { createBuildWorkspaceSettingsService, task } from "../test-support/task-workflow-harness";
import { createTaskWorktreeRestore } from "./restore-task-worktree";

const input = { workspaceId: "repo", taskId: "task-1" };
const fixture = async (worktreeCopyPaths: string[] = []) => {
  const tracker = createTempDirectoryTracker();
  onTestFinished(tracker.cleanup);
  const { cloneA, cloneB, worktreeBaseB, initialBeta, initialMain } =
    await createTwoCloneFixture(tracker);
  const claims = new Set(["custom-name"]);
  const branchClaims = createTaskBranchClaimsTestDouble({
    readTask: () => Effect.succeed([...claims]),
    claim: (input) =>
      Effect.sync(() => {
        for (const { branchName } of input.claims) claims.add(branchName);
      }),
    release: ({ branchNames }) =>
      Effect.sync(() => {
        for (const name of branchNames) claims.delete(name);
      }),
  });
  const env = createRunnerEnvironment(cloneB, worktreeBaseB, TEST_RUNNER_ID, "Local", {
    branchClaims,
  });
  const worktreePath = await Effect.runPromise(env.worktreeStart.resolveTaskWorktree(input));
  const service = serviceOnTestRunner(
    createTaskWorktreeRestore({
      taskStore: createTaskStoreTestDouble({
        getTask: () =>
          Effect.succeed(
            task({ id: input.taskId, status: "in_progress", runnerId: TEST_RUNNER_ID }),
          ),
      }),
      gitPort: env.git,
      taskCleanup: {
        readTaskCheckout: () => Effect.succeed({ worktreePath, branchClaims: [...claims] }),
      },
      worktreeStart: env.worktreeStart,
      taskSessionLifecycleCoordinator: env.lifecycle,
      workspaceSettingsService: createBuildWorkspaceSettingsService({
        workspaceId: input.workspaceId,
        repoPath: cloneB,
        hooks: { beforeWorktreeRemoval: [] },
        worktreeCopyPaths,
      }),
    }),
  );
  return {
    cloneA,
    cloneB,
    worktreePath,
    initialBeta,
    initialMain,
    env,
    check: (sessionDirectory: string) =>
      Effect.runPromise(service.taskWorktreeRecoveryRequired({ ...input, sessionDirectory })),
    options: () => Effect.runPromise(service.getTaskWorktreeRestoreOptions(input)),
    restore: (source: TaskWorktreeRestoreSource) =>
      Effect.runPromise(service.restoreTaskWorktree({ ...input, source })),
  };
};

test("only offers recovery for a session in the missing task folder", async () => {
  const { check, cloneB, worktreePath } = await fixture();
  expect(await check(cloneB)).toBe(false);
  expect(await check(cloneB + "/old/task-1")).toBe(false);
  expect(await check(worktreePath + "/")).toBe(true);
});

test("propagates an incompatible runner instead of marking the remote unavailable", async () => {
  const { env, options } = await fixture();
  env.git.listBranches = () => Effect.fail(runnerFailure(TEST_RUNNER_ID, "function_unavailable"));
  await expect(options().catch(readRunnerFailure)).resolves.toMatchObject({
    kind: "function_unavailable",
  });
});

test("reattaches a claimed branch after removal outside Git and keeps its tip on a setup failure", async () => {
  const { cloneB, worktreePath, initialBeta, options, restore, env } = await fixture();
  runGit(cloneB, ["worktree", "add", "-b", "custom-name", worktreePath, "origin/beta"]);
  await rm(worktreePath, { recursive: true });
  runGit(cloneB, ["remote", "set-url", "origin", "./disconnected"]);
  const local = { kind: "local", branch: "custom-name", remote: null } as const;
  expect(await options()).toEqual([local]);
  const attempt = await Effect.runPromise(
    Effect.result(
      env.worktreeStart.prepareTask({
        ...input,
        repoPath: cloneB,
        branch: local.branch,
        startPoint: "refs/heads/custom-name",
        upstreamRemote: null,
        restoreFrom: "local",
        copyPaths: ["../outside"],
        actions: { items: [], defaultActionId: null },
      }),
    ),
  );
  expect(attempt._tag).toBe("Failure");
  expect(existsSync(worktreePath)).toBe(false);
  expect(runGit(cloneB, ["rev-parse", "custom-name"])).toBe(initialBeta);
  await restore(local);
  expect(runGit(worktreePath, ["branch", "--show-current"])).toBe(local.branch);
  expect(runGit(worktreePath, ["rev-parse", "HEAD"])).toBe(initialBeta);
  await expect(restore(local)).rejects.toThrow("already exists");
});

test("offers a renamed branch again after the setup of its restore fails", async () => {
  const { cloneB, worktreePath, initialBeta, options, restore } = await fixture(["../outside"]);
  runGit(cloneB, ["worktree", "add", "-b", "renamed-by-user", worktreePath, "origin/beta"]);
  await rm(worktreePath, { recursive: true });
  const local = { kind: "local", branch: "renamed-by-user", remote: null } as const;
  expect(await options()).toEqual([local]);
  await expect(restore(local)).rejects.toThrow();
  expect(runGit(cloneB, ["rev-parse", local.branch])).toBe(initialBeta);
  expect(await options()).toEqual([local]);
});

test("offers a task branch published after the clone and tracks its exact remote tip", async () => {
  const { cloneA, cloneB, worktreePath, initialBeta, options, restore } = await fixture();
  runGit(cloneB, ["remote", "add", "backup", "./disconnected"]);
  const remote = { kind: "remote", branch: "odt/task-1-feature", remote: "origin" } as const;
  runGit(cloneA, ["push", "origin", `beta:refs/heads/${remote.branch}`]);
  // Git lists backup first, but the clients preselect the branch of origin.
  expect(await options()).toEqual([
    remote,
    expect.objectContaining({ kind: "unavailable", remote: "backup" }),
  ]);
  expect(existsSync(worktreePath)).toBe(false);
  await restore(remote);
  expect(runGit(worktreePath, ["rev-parse", "HEAD"])).toBe(initialBeta);
  expect(runGit(worktreePath, ["rev-parse", "--abbrev-ref", "@{upstream}"])).toBe(
    `origin/${remote.branch}`,
  );
});

test("keeps the previous branch claim when setup fails after fetching a renamed branch", async () => {
  const { cloneA, worktreePath, options, restore } = await fixture(["../outside"]);
  const remote = { kind: "remote", branch: "custom-name", remote: "origin" } as const;
  runGit(cloneA, ["push", "origin", "beta:refs/heads/custom-name"]);
  expect(await options()).toEqual([remote]);
  await expect(restore(remote)).rejects.toThrow("outside");
  expect(existsSync(worktreePath)).toBe(false);
  expect(await options()).toEqual([remote]);
});

test("offers the target only when the task branch is gone and rejects stale choices", async () => {
  const { cloneA, cloneB, worktreePath, initialMain, options, restore } = await fixture();
  const target = { kind: "target", branch: "main", remote: "origin" } as const;
  runGit(cloneA, ["push", "origin", "beta:refs/heads/odt/task-1-task-1"]);
  runGit(cloneB, ["fetch", "origin"]);
  runGit(cloneA, ["push", "origin", "--delete", "odt/task-1-task-1"]);
  expect(await options()).toEqual([target]);
  await expect(restore({ ...target, branch: "beta" })).rejects.toThrow(
    "available branches changed",
  );
  expect(existsSync(worktreePath)).toBe(false);
  await restore(target);
  expect(runGit(worktreePath, ["rev-parse", "HEAD"])).toBe(initialMain);
  expect(runGit(worktreePath, ["branch", "--show-current"])).toBe("odt/task-1-task-1");
});

test("does not offer a fresh branch when the remote cannot be checked", async () => {
  const { cloneB, options, worktreePath } = await fixture();
  runGit(cloneB, ["remote", "set-url", "origin", "./disconnected"]);
  expect(await options()).toEqual([
    expect.objectContaining({
      kind: "unavailable",
      remote: "origin",
      message: expect.stringContaining("disconnected"),
    }),
  ]);
  expect(existsSync(worktreePath)).toBe(false);
});
