import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { Deferred, Effect, Fiber } from "effect";
import { selectedRunnerId } from "../../ports/runner-registry-port";
import { gitFixtureCommand, gitFixtureEnv } from "../../test-support/git-repository-fixture";
import { createTestRunnerConnection } from "../../test-support/test-runner";
import { withWorkspaceSessionTarget } from "../workspaces/workspace-session-target";
import { withRestoredWorkspaceSessionWorktree } from "../workspaces/workspace-session-worktree-lifecycle";
import { createRunnerGitRefreshService } from "./runner-git-refresh-service";
import {
  commitFile,
  createRunnerEnvironment,
  createTaskPrep,
  createTempDirectoryTracker,
  createTwoCloneFixture,
  createWorkspaceRepoConfig,
  runGit,
} from "./test-support/worktree-target-fetch-fixture";

const tempDirs = createTempDirectoryTracker();

afterEach(async () => {
  await tempDirs.cleanup();
});

describe("worktree target fetch integration (real Git)", () => {
  test("two clones: advancing remote while runner is offline starts new task at latest commit immediately on reconnect", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000b1";
    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Runner B",
    );

    // Existing worktree on Runner B must not move when remote advances or new tasks start.
    const existingWt = path.join(fixture.root, "existing-wt");
    runGit(fixture.cloneB, [
      "worktree",
      "add",
      "-b",
      "existing-feature",
      existingWt,
      "origin/main",
    ]);
    const existingWtHeadBefore = runGit(existingWt, ["rev-parse", "HEAD"]);

    // Runner B goes offline.
    const initialConn = await Effect.runPromise(
      env.runners.registry.resolve({ runnerId: runnerBId }),
    );
    await Effect.runPromise(env.runners.detached(initialConn));

    // Advance origin/main from Clone A while Runner B is offline.
    runGit(fixture.cloneA, ["checkout", "main"]);
    const latestMain = await commitFile(fixture.cloneA, "README.md", "v2\n", "advance main");
    runGit(fixture.cloneA, ["push", "origin", "main"]);

    // Confirm Runner B's clone is still stale before reconnect.
    expect(runGit(fixture.cloneB, ["rev-parse", "refs/remotes/origin/main"])).toBe(
      fixture.initialMain,
    );

    // Start background ref refresh service and reconnect Runner B.
    const refresh = createRunnerGitRefreshService({
      runners: env.runners,
      runnerSettings: {
        readValues: () =>
          Effect.gen(function* () {
            const id = yield* selectedRunnerId;
            return {
              runnerId: id,
              checkouts: new Map([
                [
                  "repo",
                  {
                    repoPath: fixture.cloneB,
                    worktreeBasePath: fixture.worktreeBaseB,
                    defaultWorktreeBasePath: fixture.worktreeBaseB,
                    effectiveWorktreeBasePath: fixture.worktreeBaseB,
                  },
                ],
              ]),
              runtimes: new Map(),
            };
          }),
      },
      git: env.git,
      remoteFetch: env.remoteFetch,
      settingsConfig: {
        readWorkspaceCatalogSnapshot: () =>
          Effect.succeed({
            catalogRevision: 1,
            workspaceOrder: ["repo"],
            activeWorkspace: "repo",
            workspaces: [{ workspaceId: "repo", workspaceName: "DemoRepo" }],
          }),
      },
      logFailure: () => Effect.void,
    });
    await Effect.runPromise(refresh.start());

    try {
      const reconnected = createTestRunnerConnection(runnerBId);
      await Effect.runPromise(
        env.runners.attach(reconnected, { appVersion: "1.6.0", platform: "darwin" }),
      );
      await Effect.runPromise(env.runners.setStatus(reconnected, "online"));

      // Immediately start a task on Runner B (workspace default target origin/main).
      const prep = createTaskPrep(env, fixture.cloneB, { taskId: "task-reconnect" });
      const prepared = await Effect.runPromise(
        prep.prepare({
          workspaceId: "repo",
          taskId: "task-reconnect",
          role: "build",
          runtimeKind: "opencode",
        }),
      );

      expect(runGit(prepared.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestMain);
      expect(runGit(existingWt, ["rev-parse", "HEAD"])).toBe(existingWtHeadBefore);
      expect(runGit(fixture.cloneB, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("develop");
    } finally {
      await Effect.runPromise(refresh.shutdown());
    }
  });

  test("Workspace Session on develop checkout targeting origin/beta fetches past the 5-minute cache window and preserves uncommitted changes", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000b2";
    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Runner B",
    );

    // Put staged, unstaged, and untracked changes in Runner B's develop checkout.
    await writeFile(path.join(fixture.cloneB, "staged.txt"), "staged\n", "utf8");
    runGit(fixture.cloneB, ["add", "staged.txt"]);
    await writeFile(path.join(fixture.cloneB, "develop.txt"), "dirty unstaged\n", "utf8");
    await writeFile(path.join(fixture.cloneB, "untracked.txt"), "untracked\n", "utf8");

    // Warm the 5-minute fetch cache right before advancing origin/beta.
    const warmup = await Effect.runPromise(
      env.remoteFetch.fetch({ repoPath: fixture.cloneB, remote: "origin", force: false }),
    );
    expect(warmup.outcome).toBe("fetched");

    // Advance origin/beta within the 5-minute cache window.
    runGit(fixture.cloneA, ["checkout", "beta"]);
    const latestBeta = await commitFile(fixture.cloneA, "beta.txt", "beta v2\n", "advance beta");
    runGit(fixture.cloneA, ["push", "origin", "beta"]);

    // Verify a non-forced fetch would have considered origin fresh (stale cache).
    const cachedCheck = await Effect.runPromise(
      env.remoteFetch.fetch({ repoPath: fixture.cloneB, remote: "origin", force: false }),
    );
    expect(cachedCheck.outcome).toBe("fresh");
    expect(runGit(fixture.cloneB, ["rev-parse", "refs/remotes/origin/beta"])).toBe(
      fixture.initialBeta,
    );

    // Start Workspace Session targeting origin/beta from the develop checkout.
    const repoConfig = createWorkspaceRepoConfig(fixture.cloneB, runnerBId);
    const created = await Effect.runPromise(
      withWorkspaceSessionTarget(
        {
          git: env.git,
          filesystem: env.filesystem,
          worktreeFiles: env.worktreeFiles,
          lifecycle: env.lifecycle,
          worktreeStart: env.worktreeStart,
          sessionFolders: env.sessionFolders,
          runners: env.runners.registry,
        },
        {
          owner: { workspaceId: "repo", sessionId: "session-beta" },
          destination: {
            location: "local_worktree",
            worktree: { mode: "from_name", name: "beta-work", branchName: "odt/beta-work" },
          },
          repoConfig,
          targetBranch: { remote: "origin", branch: "beta" },
          runnerId: runnerBId,
        },
        (target, retain) => {
          retain();
          return Effect.succeed(target);
        },
      ),
    );

    expect(created.kind).toBe("local_worktree");
    expect(runGit(created.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestBeta);

    // Main checkout stays on develop with all local changes preserved.
    expect(runGit(fixture.cloneB, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("develop");
    expect(runGit(fixture.cloneB, ["rev-parse", "HEAD"])).toBe(fixture.initialDevelop);
    const statusRaw = execFileSync(gitFixtureCommand, ["status", "--porcelain"], {
      cwd: fixture.cloneB,
      env: gitFixtureEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const statusLines = statusRaw.trimEnd().split("\n").sort();
    expect(statusLines).toEqual([" M develop.txt", "?? untracked.txt", "A  staged.txt"]);

    // Now advance beta again, remove the worktree + branch, and restore it -> also fetches fresh!
    const betaV3 = await commitFile(fixture.cloneA, "beta.txt", "beta v3\n", "advance beta v3");
    runGit(fixture.cloneA, ["push", "origin", "beta"]);
    runGit(fixture.cloneB, ["worktree", "remove", "--force", created.workingDirectory]);
    runGit(fixture.cloneB, ["branch", "-D", "odt/beta-work"]);

    const restored = await Effect.runPromise(
      withRestoredWorkspaceSessionWorktree(
        {
          checkoutReads: {
            validateSessionTarget: () => Effect.die(new Error("unused")),
          },
          sessionWorktrees: {
            readLeftover: () => Effect.die(new Error("unused")),
            removeSessionWorktree: () => Effect.die(new Error("unused")),
          },
          git: env.git,
          filesystem: env.filesystem,
          worktreeFiles: env.worktreeFiles,
          worktreeStart: env.worktreeStart,
          runners: env.runners.registry,
        },
        { workspaceId: "repo", sessionId: "session-beta" },
        { ...repoConfig, repoPath: fixture.cloneB },
        {
          kind: "local_worktree",
          workingDirectory: created.workingDirectory,
          branchName: "odt/beta-work",
          worktreeState: "removed",
        },
        { remote: "origin", branch: "beta" },
        (target) => Effect.succeed(target),
        runnerBId,
      ),
    );
    expect(runGit(restored.workingDirectory, ["rev-parse", "HEAD"])).toBe(betaV3);
  });

  test("concurrent starts share one fetch and both start at the latest remote commit", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000b3";
    let fetchCount = 0;
    let refspecReads = 0;
    const firstFetchEntered = Deferred.makeUnsafe<void>();
    const secondRefspecDone = Deferred.makeUnsafe<void>();
    const releaseFetch = Deferred.makeUnsafe<void>();

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Runner B",
      {
        gitWrap: (git) => ({
          ...git,
          readRemoteFetchRefspecs: (repoPath, remote) =>
            git.readRemoteFetchRefspecs(repoPath, remote).pipe(
              Effect.tap(() =>
                Effect.gen(function* () {
                  refspecReads += 1;
                  if (refspecReads === 2) {
                    yield* Deferred.succeed(secondRefspecDone, undefined);
                  }
                }),
              ),
            ),
          fetchRemote: (repoPath, remote) =>
            Effect.gen(function* () {
              fetchCount += 1;
              yield* Deferred.succeed(firstFetchEntered, undefined);
              yield* Deferred.await(releaseFetch);
              return yield* git.fetchRemote(repoPath, remote);
            }),
        }),
      },
    );

    runGit(fixture.cloneA, ["checkout", "main"]);
    const latestMain = await commitFile(
      fixture.cloneA,
      "README.md",
      "concurrent\n",
      "concurrent main",
    );
    runGit(fixture.cloneA, ["push", "origin", "main"]);

    const prep1 = createTaskPrep(env, fixture.cloneB, { taskId: "task-c1" });
    const prep2 = createTaskPrep(env, fixture.cloneB, { taskId: "task-c2" });

    const [first, second] = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber1 = yield* Effect.forkChild(
          prep1.prepare({
            workspaceId: "repo",
            taskId: "task-c1",
            role: "build",
            runtimeKind: "opencode",
          }),
        );
        yield* Deferred.await(firstFetchEntered);
        const fiber2 = yield* Effect.forkChild(
          prep2.prepare({
            workspaceId: "repo",
            taskId: "task-c2",
            role: "build",
            runtimeKind: "opencode",
          }),
        );
        // Wait until fiber2 finishes reading refspecs and joins the shared flight.
        yield* Deferred.await(secondRefspecDone);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Deferred.succeed(releaseFetch, undefined);
        return [yield* Fiber.join(fiber1), yield* Fiber.join(fiber2)] as const;
      }),
    );

    expect(fetchCount).toBe(1);
    expect(runGit(first.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestMain);
    expect(runGit(second.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestMain);
  });

  test("failed authentication stops before creating branch or worktree and reports runner, repository, target, and reason", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000b4";
    // Configure an SSH remote with a non-interactive SSH command that fails authentication.
    runGit(fixture.cloneB, ["remote", "set-url", "origin", "ssh://example.invalid/repo.git"]);
    runGit(fixture.cloneB, [
      "config",
      "core.sshCommand",
      "sh -c 'echo \"Permission denied (publickey).\" >&2; exit 128'",
    ]);
    // Local `main` already exists in the clone; prove it is never silently used when fetch fails.

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Auth Runner",
    );
    const prep = createTaskPrep(env, fixture.cloneB, { taskId: "task-auth" });

    const taskFailure = await Effect.runPromise(
      Effect.flip(
        prep.prepare({
          workspaceId: "repo",
          taskId: "task-auth",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );

    expect(taskFailure.message).toContain("Auth Runner");
    expect(taskFailure.message).toContain(`DemoRepo (${fixture.cloneB})`);
    expect(taskFailure.message).toContain("origin/main");
    expect(taskFailure.message).toContain("Permission denied (publickey)");
    expect(taskFailure.message).toContain("Retry or select another target branch.");
    // No worktree or task branch created.
    expect(runGit(fixture.cloneB, ["worktree", "list", "--porcelain"])).not.toContain("task-auth");
    expect(runGit(fixture.cloneB, ["branch", "--list", "odt/*"])).toBe("");
  });

  test("unreachable remote stops before creating branch or worktree and never uses stale refs or local branches", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000b5";
    runGit(fixture.cloneB, [
      "remote",
      "set-url",
      "origin",
      path.join(fixture.root, "missing-remote.git"),
    ]);
    runGit(fixture.cloneB, ["branch", "beta", fixture.initialBeta]);

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Offline Box",
    );
    const repoConfig = createWorkspaceRepoConfig(fixture.cloneB, runnerBId);

    const failure = await Effect.runPromise(
      Effect.flip(
        withWorkspaceSessionTarget(
          {
            git: env.git,
            filesystem: env.filesystem,
            worktreeFiles: env.worktreeFiles,
            lifecycle: env.lifecycle,
            worktreeStart: env.worktreeStart,
            sessionFolders: env.sessionFolders,
            runners: env.runners.registry,
          },
          {
            owner: { workspaceId: "repo", sessionId: "session-unreachable" },
            destination: {
              location: "local_worktree",
              worktree: { mode: "from_name", name: "should-not-exist", branchName: "odt/nope" },
            },
            repoConfig,
            targetBranch: { remote: "origin", branch: "beta" },
            runnerId: runnerBId,
          },
          () => Effect.die(new Error("must not reach use")),
        ),
      ),
    );

    expect(failure.message).toContain("Offline Box");
    expect(failure.message).toContain(`DemoRepo (${fixture.cloneB})`);
    expect(failure.message).toContain("origin/beta");
    expect(failure.message).toContain("git fetch origin failed");
    expect(failure.message).toContain("Retry or select another target branch.");
    expect(runGit(fixture.cloneB, ["branch", "--list", "odt/nope"])).toBe("");
  });

  test("deleted remote target prunes stale tracking ref and refuses to fall back to local branch of the same name", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000b6";

    // Create a local branch `beta` on Runner B while stale refs/remotes/origin/beta still exists.
    runGit(fixture.cloneB, ["branch", "beta", fixture.initialBeta]);
    // Delete `beta` on the remote.
    runGit(fixture.cloneA, ["push", "origin", "--delete", "beta"]);

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Prune Runner",
    );

    // Task start with explicit deleted target origin/beta fails cleanly.
    const prep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-deleted",
      taskTargetBranch: { remote: "origin", branch: "beta" },
    });
    const taskError = await Effect.runPromise(
      Effect.flip(
        prep.prepare({
          workspaceId: "repo",
          taskId: "task-deleted",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );

    expect(taskError.message).toContain("Prune Runner");
    expect(taskError.message).toContain(`DemoRepo (${fixture.cloneB})`);
    expect(taskError.message).toContain("origin/beta");
    expect(taskError.message).toContain("no longer exists on remote origin");
    expect(taskError.message).toContain("Retry or select another target branch.");
    expect(runGit(fixture.cloneB, ["branch", "--list", "odt/*"])).toBe("");

    // Workspace Session targeting origin/beta also stops cleanly without using local `beta`.
    const wsError = await Effect.runPromise(
      Effect.flip(
        withWorkspaceSessionTarget(
          {
            git: env.git,
            filesystem: env.filesystem,
            worktreeFiles: env.worktreeFiles,
            lifecycle: env.lifecycle,
            worktreeStart: env.worktreeStart,
            sessionFolders: env.sessionFolders,
            runners: env.runners.registry,
          },
          {
            owner: { workspaceId: "repo", sessionId: "session-deleted" },
            destination: {
              location: "local_worktree",
              worktree: { mode: "from_name", name: "deleted-beta", branchName: "odt/deleted-beta" },
            },
            repoConfig: createWorkspaceRepoConfig(fixture.cloneB, runnerBId),
            targetBranch: { remote: "origin", branch: "beta" },
            runnerId: runnerBId,
          },
          () => Effect.die(new Error("must not reach use")),
        ),
      ),
    );

    expect(wsError.message).toContain("Prune Runner");
    expect(wsError.message).toContain(`DemoRepo (${fixture.cloneB})`);
    expect(wsError.message).toContain("origin/beta");
    expect(wsError.message).toContain("no longer exists on remote origin");
    expect(wsError.message).toContain("Retry or select another target branch.");
    expect(runGit(fixture.cloneB, ["branch", "--list", "odt/deleted-beta"])).toBe("");
  });

  test("local-only target, existing branch selection, pinned commits, and reused task worktrees do not fetch", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000b7";
    // Make origin unreachable so any accidental fetch fails loudly!
    runGit(fixture.cloneB, [
      "remote",
      "set-url",
      "origin",
      path.join(fixture.root, "unreachable.git"),
    ]);
    runGit(fixture.cloneB, ["branch", "local-only", fixture.initialDevelop]);
    runGit(fixture.cloneB, ["branch", "existing-local", fixture.initialMain]);

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Local Runner",
    );
    const repoConfig = createWorkspaceRepoConfig(fixture.cloneB, runnerBId);

    // 1. Task with local-only target creates worktree from refs/heads/local-only without fetching.
    const prep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-local",
      taskTargetBranch: { branch: "local-only" },
    });
    const preparedTask = await Effect.runPromise(
      prep.prepare({
        workspaceId: "repo",
        taskId: "task-local",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(preparedTask.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      fixture.initialDevelop,
    );

    // 2. Reusing an existing task worktree does not fetch even if target is remote.
    const reusePrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-local",
      taskTargetBranch: { remote: "origin", branch: "main" },
    });
    const reused = await Effect.runPromise(
      reusePrep.prepare({
        workspaceId: "repo",
        taskId: "task-local",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(reused.workingDirectory).toBe(preparedTask.workingDirectory);

    // 3. Workspace Session with local-only target does not fetch.
    const localSession = await Effect.runPromise(
      withWorkspaceSessionTarget(
        {
          git: env.git,
          filesystem: env.filesystem,
          worktreeFiles: env.worktreeFiles,
          lifecycle: env.lifecycle,
          worktreeStart: env.worktreeStart,
          sessionFolders: env.sessionFolders,
          runners: env.runners.registry,
        },
        {
          owner: { workspaceId: "repo", sessionId: "session-local" },
          destination: {
            location: "local_worktree",
            worktree: { mode: "from_name", name: "local-ws", branchName: "odt/local-ws" },
          },
          repoConfig,
          targetBranch: { branch: "local-only" },
          runnerId: runnerBId,
        },
        (target, retain) => {
          retain();
          return Effect.succeed(target);
        },
      ),
    );
    expect(runGit(localSession.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      fixture.initialDevelop,
    );

    // 4. Workspace Session with existing branch selection does not fetch.
    const existingBranchSession = await Effect.runPromise(
      withWorkspaceSessionTarget(
        {
          git: env.git,
          filesystem: env.filesystem,
          worktreeFiles: env.worktreeFiles,
          lifecycle: env.lifecycle,
          worktreeStart: env.worktreeStart,
          sessionFolders: env.sessionFolders,
          runners: env.runners.registry,
        },
        {
          owner: { workspaceId: "repo", sessionId: "session-existing-branch" },
          destination: {
            location: "local_worktree",
            worktree: { mode: "from_branch", name: "existing-br", branchName: "existing-local" },
          },
          repoConfig,
          targetBranch: { remote: "origin", branch: "main" },
          runnerId: runnerBId,
        },
        (target, retain) => {
          retain();
          return Effect.succeed(target);
        },
      ),
    );
    expect(runGit(existingBranchSession.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      fixture.initialMain,
    );

    // 5. Workspace Session fork with a pinned commit does not fetch.
    const pinnedSession = await Effect.runPromise(
      withWorkspaceSessionTarget(
        {
          git: env.git,
          filesystem: env.filesystem,
          worktreeFiles: env.worktreeFiles,
          lifecycle: env.lifecycle,
          worktreeStart: env.worktreeStart,
          sessionFolders: env.sessionFolders,
          runners: env.runners.registry,
        },
        {
          owner: { workspaceId: "repo", sessionId: "session-pinned" },
          destination: {
            location: "local_worktree",
            worktree: { mode: "from_name", name: "pinned-fork", branchName: "odt/pinned-fork" },
          },
          repoConfig,
          targetBranch: { remote: "origin", branch: "main" },
          startPoint: fixture.initialBeta,
          runnerId: runnerBId,
        },
        (target, retain) => {
          retain();
          return Effect.succeed(target);
        },
      ),
    );
    expect(runGit(pinnedSession.workingDirectory, ["rev-parse", "HEAD"])).toBe(fixture.initialBeta);
  });
});
