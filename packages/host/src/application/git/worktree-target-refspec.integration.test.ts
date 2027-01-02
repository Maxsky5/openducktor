import { afterEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { Effect } from "effect";
import { withWorkspaceSessionTarget } from "../workspaces/workspace-session-target";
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

describe("worktree target refspec and @{upstream} integration (real Git)", () => {
  test("restricted refspec preserves non-head mappings and stops on deleted targets", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000b8";

    // Add a live non-head pull request ref on the remote (`refs/pull/42/head`) with no matching
    // branch `refs/heads/pr/42`, and configure cloneB with restricted branch refspecs + PR mapping.
    runGit(fixture.cloneA, ["checkout", "main"]);
    runGit(fixture.cloneA, ["push", "origin", "HEAD:refs/pull/42/head"]);
    const pr42Oid = runGit(fixture.cloneA, ["rev-parse", "HEAD"]);

    runGit(fixture.cloneB, [
      "config",
      "--replace-all",
      "remote.origin.fetch",
      "+refs/heads/main:refs/remotes/origin/main",
    ]);
    runGit(fixture.cloneB, [
      "config",
      "--add",
      "remote.origin.fetch",
      "+refs/heads/odt/*:refs/remotes/origin/odt/*",
    ]);
    runGit(fixture.cloneB, [
      "config",
      "--add",
      "remote.origin.fetch",
      "+refs/pull/*/head:refs/remotes/origin/pr/*",
    ]);

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Restricted Runner",
    );

    // 1. Shared refresh preserves configured non-head PR mapping (never prunes origin/pr/42).
    const sharedRefresh = await Effect.runPromise(
      env.remoteFetch.fetch({ repoPath: fixture.cloneB, remote: "origin", force: true }),
    );
    expect(sharedRefresh.outcome).toBe("fetched");
    expect(runGit(fixture.cloneB, ["rev-parse", "refs/remotes/origin/pr/42"])).toBe(pr42Oid);

    // Advance `beta` on remote from cloneA while cloneB still has an old refs/remotes/origin/beta.
    runGit(fixture.cloneA, ["checkout", "beta"]);
    const latestBeta = await commitFile(
      fixture.cloneA,
      "beta.txt",
      "restricted beta v2\n",
      "advance beta under restricted refspec",
    );
    runGit(fixture.cloneA, ["push", "origin", "beta"]);

    // 2. Task targeting origin/beta updates refs/remotes/origin/beta despite restricted refspecs
    // and keeps refs/remotes/origin/pr/42 alive.
    const prep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-restricted",
      taskTargetBranch: { remote: "origin", branch: "beta" },
    });
    const prepared = await Effect.runPromise(
      prep.prepare({
        workspaceId: "repo",
        taskId: "task-restricted",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(prepared.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestBeta);
    expect(runGit(fixture.cloneB, ["rev-parse", "refs/remotes/origin/pr/42"])).toBe(pr42Oid);

    // 3. Deleting `beta` on the remote stops creation even though a stale local tracking ref still
    // exists under restricted refspecs, and still keeps refs/remotes/origin/pr/42 alive.
    runGit(fixture.cloneA, ["push", "origin", "--delete", "beta"]);
    const prepDeleted = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-restricted-deleted",
      taskTargetBranch: { remote: "origin", branch: "beta" },
    });
    const deletedError = await Effect.runPromise(
      Effect.flip(
        prepDeleted.prepare({
          workspaceId: "repo",
          taskId: "task-restricted-deleted",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );
    expect(deletedError.message).toContain("Restricted Runner");
    expect(deletedError.message).toContain("origin/beta");
    expect(deletedError.message).toContain("no longer exists on remote origin");
    expect(runGit(fixture.cloneB, ["rev-parse", "refs/remotes/origin/pr/42"])).toBe(pr42Oid);
  }, 15_000);

  test("single-branch clone checks upstream refspec before creation and succeeds once odt/* is mapped", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);

    // Pure single-branch clone of `main` (without `develop` or `odt/*` mapped) reports the exact
    // upstream refspec requirement BEFORE creating any branch or worktree, keeping config untouched.
    const singleClone = path.join(fixture.root, "single-branch-clone");
    const singleWorktreeBase = path.join(fixture.root, "single-branch-worktrees");
    runGit(fixture.root, [
      "clone",
      "--single-branch",
      "--branch",
      "main",
      fixture.bareRemote,
      singleClone,
    ]);
    const originalFetchConfig = runGit(singleClone, ["config", "--get-all", "remote.origin.fetch"]);
    expect(originalFetchConfig).toBe("+refs/heads/main:refs/remotes/origin/main");
    const singleRunnerId = "00000000-0000-4000-8000-0000000000b9";
    const singleEnv = createRunnerEnvironment(
      singleClone,
      singleWorktreeBase,
      singleRunnerId,
      "Single Branch Runner",
    );
    const singleTaskPrep = createTaskPrep(singleEnv, singleClone, {
      taskId: "task-single-branch",
      taskTargetBranch: { remote: "origin", branch: "develop" },
    });
    const singleTaskError = await Effect.runPromise(
      Effect.flip(
        singleTaskPrep.prepare({
          workspaceId: "repo",
          taskId: "task-single-branch",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );
    expect(singleTaskError.message).toContain("remote.origin.fetch");
    expect(singleTaskError.message).toContain("config --add remote.origin.fetch");
    // No branch or worktree was created and user's fetch config stayed intact.
    expect(runGit(singleClone, ["branch", "--list", "odt/*"])).toBe("");
    expect(runGit(singleClone, ["worktree", "list", "--porcelain"])).not.toContain(
      "task-single-branch",
    );
    expect(runGit(singleClone, ["config", "--get-all", "remote.origin.fetch"])).toBe(
      originalFetchConfig,
    );

    // 5. Adding only `odt/*` mapping (still NOT mapping `develop`) lets full task AND Workspace
    // Session preparation succeed against `origin/develop` with verified upstreams.
    runGit(singleClone, [
      "config",
      "--add",
      "remote.origin.fetch",
      "+refs/heads/odt/*:refs/remotes/origin/odt/*",
    ]);
    const singlePreparedTask = await Effect.runPromise(
      singleTaskPrep.prepare({
        workspaceId: "repo",
        taskId: "task-single-branch",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(singlePreparedTask.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      fixture.initialDevelop,
    );
    const taskBranchName = runGit(singlePreparedTask.workingDirectory, [
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ]);
    expect(
      runGit(singlePreparedTask.workingDirectory, [
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{upstream}",
      ]),
    ).toBe(`origin/${taskBranchName}`);

    const singleWs = await Effect.runPromise(
      withWorkspaceSessionTarget(
        {
          git: singleEnv.git,
          filesystem: singleEnv.filesystem,
          worktreeFiles: singleEnv.worktreeFiles,
          lifecycle: singleEnv.lifecycle,
          worktreeStart: singleEnv.worktreeStart,
          sessionFolders: singleEnv.sessionFolders,
          runners: singleEnv.runners.registry,
        },
        {
          owner: { workspaceId: "repo", sessionId: "session-single-branch" },
          destination: {
            location: "local_worktree",
            worktree: { mode: "from_name", name: "single-ws", branchName: "odt/single-ws" },
          },
          repoConfig: createWorkspaceRepoConfig(singleClone, singleRunnerId),
          targetBranch: { remote: "origin", branch: "develop" },
          runnerId: singleRunnerId,
        },
        (target, retain) => {
          retain();
          return Effect.succeed(target);
        },
      ),
    );
    expect(runGit(singleWs.workingDirectory, ["rev-parse", "HEAD"])).toBe(fixture.initialDevelop);
    expect(
      runGit(singleWs.workingDirectory, [
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{upstream}",
      ]),
    ).toBe("origin/odt/single-ws");
  }, 15_000);

  test("@{upstream} fetches remote tracked upstream, keeps existing worktrees offline-safe, and fails when unreachable", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000ba";

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Upstream Runner",
    );

    // Clone B currently has `develop` checked out tracking `origin/develop`. Advance `develop` on remote.
    runGit(fixture.cloneA, ["checkout", "develop"]);
    const latestDevelop = await commitFile(
      fixture.cloneA,
      "develop.txt",
      "develop v2\n",
      "advance develop for upstream",
    );
    runGit(fixture.cloneA, ["push", "origin", "develop"]);

    // 1. Task with @{upstream} fetches origin and starts at the latest origin/develop commit.
    const upstreamPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-remote",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const preparedRemote = await Effect.runPromise(
      upstreamPrep.prepare({
        workspaceId: "repo",
        taskId: "task-upstream-remote",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(preparedRemote.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestDevelop);

    // 2. Existing task worktree with @{upstream} stays offline-safe (no fetch even if remote is broken).
    runGit(fixture.cloneB, [
      "remote",
      "set-url",
      "origin",
      path.join(fixture.root, "unreachable-upstream.git"),
    ]);
    const reused = await Effect.runPromise(
      upstreamPrep.prepare({
        workspaceId: "repo",
        taskId: "task-upstream-remote",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(reused.workingDirectory).toBe(preparedRemote.workingDirectory);

    // 3. New task with @{upstream} fails clearly when the tracked remote is unreachable.
    const unreachablePrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-unreachable",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const unreachableError = await Effect.runPromise(
      Effect.flip(
        unreachablePrep.prepare({
          workspaceId: "repo",
          taskId: "task-upstream-unreachable",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );
    expect(unreachableError.message).toContain("Upstream Runner");
    expect(unreachableError.message).toContain("@{upstream}");
    expect(unreachableError.message).toContain("git fetch origin failed");
  }, 15_000);

  test("renamed fetch mappings resolve source refs for @{upstream}, explicit targets, and symbolic HEAD", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000bb";
    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Renamed Mapping Runner",
    );

    // `remote.origin.fetch` maps `refs/heads/main` -> `refs/remotes/origin/stable`, while the
    // remote ALSO has a distinct `refs/heads/stable` branch on a different commit.
    runGit(fixture.cloneA, ["checkout", "-b", "stable", "main"]);
    const stableBranchCommit = await commitFile(
      fixture.cloneA,
      "stable.txt",
      "wrong stable branch\n",
      "create distinct remote stable branch",
    );
    runGit(fixture.cloneA, ["push", "origin", "stable"]);
    runGit(fixture.cloneA, ["checkout", "main"]);
    const mainLatestForRenamed = await commitFile(
      fixture.cloneA,
      "README.md",
      "main renamed tracking\n",
      "advance main for renamed tracking ref",
    );
    runGit(fixture.cloneA, ["push", "origin", "main"]);
    expect(mainLatestForRenamed).not.toBe(stableBranchCommit);

    runGit(fixture.cloneB, [
      "config",
      "--replace-all",
      "remote.origin.fetch",
      "+refs/heads/main:refs/remotes/origin/stable",
    ]);
    runGit(fixture.cloneB, [
      "config",
      "--add",
      "remote.origin.fetch",
      "+HEAD:refs/remotes/origin/default",
    ]);
    runGit(fixture.cloneB, [
      "config",
      "--add",
      "remote.origin.fetch",
      "+refs/heads/odt/*:refs/remotes/origin/odt/*",
    ]);
    runGit(fixture.cloneB, ["config", "branch.develop.remote", "origin"]);
    runGit(fixture.cloneB, ["config", "branch.develop.merge", "refs/heads/main"]);
    const renamedPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-renamed",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const preparedRenamed = await Effect.runPromise(
      renamedPrep.prepare({
        workspaceId: "repo",
        taskId: "task-upstream-renamed",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(preparedRenamed.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      mainLatestForRenamed,
    );

    // Explicit target `origin/stable` resolves `refs/heads/main`, and symbolic `+HEAD:...`
    // resolves `HEAD` instead of `refs/heads/HEAD`.
    runGit(fixture.cloneA, ["checkout", "main"]);
    const mainLatestForExplicitRenamed = await commitFile(
      fixture.cloneA,
      "README.md",
      "main explicit renamed tracking\n",
      "advance main for explicit renamed tracking ref",
    );
    runGit(fixture.cloneA, ["push", "origin", "main"]);
    const explicitRenamedPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-explicit-renamed",
      taskTargetBranch: { remote: "origin", branch: "stable" },
    });
    const preparedExplicitRenamed = await Effect.runPromise(
      explicitRenamedPrep.prepare({
        workspaceId: "repo",
        taskId: "task-explicit-renamed",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(preparedExplicitRenamed.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      mainLatestForExplicitRenamed,
    );

    const symbolicHeadPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-symbolic-head",
      taskTargetBranch: { remote: "origin", branch: "default" },
    });
    const preparedSymbolicHead = await Effect.runPromise(
      symbolicHeadPrep.prepare({
        workspaceId: "repo",
        taskId: "task-symbolic-head",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(preparedSymbolicHead.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      mainLatestForExplicitRenamed,
    );
  }, 15_000);

  test("multi-merge @{upstream}, negative fetch exclusions, unmapped upstream, and local upstream behave as expected", async () => {
    const fixture = await createTwoCloneFixture(tempDirs);
    const runnerBId = "00000000-0000-4000-8000-0000000000bc";
    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Upstream Runner",
    );

    // With multiple `branch.develop.merge` entries, `@{upstream}` fetches the first entry
    // (`refs/heads/main`), not the last (`refs/heads/beta`).
    runGit(fixture.cloneA, ["checkout", "main"]);
    const mainLatestForMultiMerge = await commitFile(
      fixture.cloneA,
      "README.md",
      "main multi merge\n",
      "advance main for multi merge test",
    );
    runGit(fixture.cloneA, ["push", "origin", "main"]);
    runGit(fixture.cloneB, [
      "config",
      "--replace-all",
      "remote.origin.fetch",
      "+refs/heads/*:refs/remotes/origin/*",
    ]);
    runGit(fixture.cloneB, ["config", "--add", "remote.origin.fetch", "^refs/heads/odt/*"]);
    runGit(fixture.cloneB, ["config", "--replace-all", "branch.develop.merge", "refs/heads/main"]);
    runGit(fixture.cloneB, ["config", "--add", "branch.develop.merge", "refs/heads/beta"]);
    const multiMergePrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-multi-merge",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const preparedMultiMerge = await Effect.runPromise(
      multiMergePrep.prepare({
        workspaceId: "repo",
        taskId: "task-upstream-multi-merge",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(preparedMultiMerge.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      mainLatestForMultiMerge,
    );
    // Negative fetch exclusions (`^refs/heads/odt/*`) do not block creating an `odt/*` branch
    // when a positive wildcard refspec maps its upstream.
    const excludedPrefixPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-negative-exclusion",
      taskTargetBranch: { remote: "origin", branch: "main" },
    });
    const preparedExcludedPrefix = await Effect.runPromise(
      excludedPrefixPrep.prepare({
        workspaceId: "repo",
        taskId: "task-negative-exclusion",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(preparedExcludedPrefix.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      mainLatestForMultiMerge,
    );

    // 5. Unmapped remote upstream (`branch.develop.merge = refs/heads/develop` not mapped by remote.origin.fetch)
    // stops before creation and explains why.
    runGit(fixture.cloneB, [
      "config",
      "--replace-all",
      "remote.origin.fetch",
      "+refs/heads/main:refs/remotes/origin/stable",
    ]);
    runGit(fixture.cloneB, [
      "config",
      "--replace-all",
      "branch.develop.merge",
      "refs/heads/develop",
    ]);
    const unmappedPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-unmapped",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const unmappedError = await Effect.runPromise(
      Effect.flip(
        unmappedPrep.prepare({
          workspaceId: "repo",
          taskId: "task-upstream-unmapped",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );
    expect(unmappedError.message).toContain("Upstream Runner");
    expect(unmappedError.message).toContain("@{upstream}");
    expect(unmappedError.message).toContain("not mapped to a remote-tracking ref");

    // 6. Local tracked upstream (`remote = "."`) does not fetch even when origin is unreachable.
    runGit(fixture.cloneB, [
      "remote",
      "set-url",
      "origin",
      path.join(fixture.root, "still-unreachable.git"),
    ]);
    runGit(fixture.cloneB, ["branch", "local-base", fixture.initialMain]);
    runGit(fixture.cloneB, ["branch", "--set-upstream-to=local-base", "develop"]);
    const localUpstreamPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-local",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const preparedLocal = await Effect.runPromise(
      localUpstreamPrep.prepare({
        workspaceId: "repo",
        taskId: "task-upstream-local",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(preparedLocal.workingDirectory, ["rev-parse", "HEAD"])).toBe(fixture.initialMain);
  }, 15_000);
});
