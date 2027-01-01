import { afterEach, describe, expect, test } from "bun:test";
import { rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DirectMergeRecord, GitMergeMethod } from "@openducktor/contracts";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../adapters/filesystem/filesystem-adapter";
import { createWorktreeFileAdapter } from "../../adapters/filesystem/worktree-file-adapter";
import { createGitCliAdapter } from "../../adapters/git/git-cli-adapter";
import { gitFixtureCommand, gitFixtureEnv } from "../../test-support/git-repository-fixture";
import { noWorktreeOwners } from "../../test-support/service-test-doubles";
import {
  commitFile,
  createTempDirectoryTracker,
  createTwoCloneFixture,
  runGit,
} from "../git/test-support/worktree-target-fetch-fixture";
import {
  createBuildSettingsConfig,
  createBuildWorkspaceSettingsService,
  createDirectMergeTaskWorktreeService,
  createTaskService,
  task,
} from "./test-support/task-workflow-harness";

const tempDirs = createTempDirectoryTracker();

afterEach(() => tempDirs.cleanup());

const targetBranch = { remote: "origin", branch: "main" };
const sourceBranch = "odt/task-1";

/** A task worktree from `origin/main`, in a checkout of `develop` whose local `main` can be old. */
const createMergeFixture = async () => {
  const { root, bareRemote, cloneA, cloneB: repo } = await createTwoCloneFixture(tempDirs);
  runGit(repo, ["config", "user.name", "Direct merge test"]);
  runGit(repo, ["config", "user.email", "direct-merge@example.invalid"]);
  runGit(repo, ["config", "commit.gpgsign", "false"]);
  const pushMain = async (fileName: string) => {
    runGit(cloneA, ["pull", "--ff-only", "origin", "main"]);
    const oid = await commitFile(cloneA, fileName, "remote\n", `Add ${fileName}`);
    runGit(cloneA, ["push", "origin", "main"]);
    return oid;
  };
  const worktree = path.join(root, "task-1");
  const addTaskWorktree = async () => {
    runGit(repo, ["fetch", "origin"]);
    runGit(repo, ["worktree", "add", "--no-track", "-b", sourceBranch, worktree, "origin/main"]);
    await commitFile(worktree, "task.txt", "task\n", "Task work");
  };
  let directMerge: DirectMergeRecord | undefined;
  let current = task({ status: "human_review", targetBranch });
  const service = createTaskService({
    gitPort: createGitCliAdapter({
      resolveCommand: () => Effect.succeed(gitFixtureCommand),
      readEnv: () => gitFixtureEnv,
    }),
    filesystem: createFilesystemAdapter(),
    worktreeFiles: createWorktreeFileAdapter(),
    worktreeOwners: noWorktreeOwners,
    settingsConfig: createBuildSettingsConfig(repo),
    taskWorktreeService: createDirectMergeTaskWorktreeService(worktree),
    workspaceSettingsService: createBuildWorkspaceSettingsService({
      workspaceId: "repo",
      repoPath: repo,
      hooks: { beforeWorktreeRemoval: [] },
    }),
    taskStore: {
      getTask: () => Effect.sync(() => current),
      listTasks: () => Effect.sync(() => [current]),
      getTaskMetadata: () =>
        Effect.sync(() => ({
          artifacts: {},
          agentSessions: [],
          ...(directMerge && { directMerge }),
        })),
      setDirectMerge: (input) =>
        Effect.sync(() => {
          directMerge = input.directMerge ?? undefined;
          return true;
        }),
      transitionTask: ({ status }) =>
        Effect.sync(() => {
          current = { ...current, status };
          return current;
        }),
    },
  });
  const scope = { workspaceId: "repo", taskId: "task-1" };
  const merge = (mergeMethod: GitMergeMethod) =>
    Effect.runPromise(
      service.directMerge({
        ...scope,
        input: {
          mergeMethod,
          removeWorktree: false,
          squashCommitMessage: "Squash task",
          expected: { taskStatus: "human_review", sourceBranch, targetBranch },
        },
      }),
    );
  /** Publishes the merge with the consent that the approval dialog reads and sends. */
  const publish = async () => {
    const approval = await Effect.runPromise(service.getApprovalContext(scope));
    if (approval.outcome !== "ready") throw new Error("Expected a ready approval context");
    const { directMerge: expectedMerge, publicationPreview: expectedPublication } =
      approval.approvalContext;
    if (!expectedMerge || !expectedPublication) throw new Error("The merge was not recorded.");
    return Effect.runPromise(
      service.completeDirectMerge({
        ...scope,
        removeWorktree: false,
        publicationConsent: { expectedMerge, expectedPublication },
      }),
    );
  };
  const snapshot = () => ({
    main: runGit(repo, ["rev-parse", "refs/heads/main"]),
    checkout: runGit(repo, ["status", "--porcelain", "--branch"]),
    task: runGit(worktree, ["rev-parse", "HEAD"]),
    worktree: runGit(worktree, ["status", "--porcelain", "--branch"]),
    directMerge,
  });
  return { bareRemote, repo, pushMain, addTaskWorktree, merge, publish, snapshot };
};
type MergeFixture = Awaited<ReturnType<typeof createMergeFixture>>;

const divergeMain = async ({ repo, pushMain }: MergeFixture) => {
  runGit(repo, ["switch", "main"]);
  await commitFile(repo, "local.txt", "local\n", "Local work");
  runGit(repo, ["switch", "develop"]);
  await pushMain("remote.txt");
};

/** Makes `origin` push to a new mirror first, and then to the remote that it fetches. */
const addPushMirror = ({ repo, bareRemote }: MergeFixture) => {
  const mirror = `${bareRemote}-mirror`;
  runGit(repo, ["clone", "--bare", bareRemote, mirror]);
  runGit(repo, ["remote", "set-url", "--push", "origin", mirror]);
  runGit(repo, ["remote", "set-url", "--push", "--add", "origin", bareRemote]);
  return mirror;
};

describe("direct merge into a remote target (real Git)", () => {
  test.each(["merge_commit", "squash", "rebase"] as const)(
    "%s updates an old local target, so the merge can be pushed",
    async (method) => {
      const fixture = await createMergeFixture();
      await fixture.pushMain("before-task.txt");
      await fixture.addTaskWorktree();
      const remoteMain = await fixture.pushMain("after-task.txt");

      expect(await fixture.merge(method)).toMatchObject({ outcome: "completed" });
      const merged = runGit(fixture.repo, ["rev-parse", "refs/heads/main"]);
      expect(runGit(fixture.repo, ["diff", "--name-only", remoteMain, merged])).toBe("task.txt");
      if (method !== "merge_commit")
        expect(runGit(fixture.repo, ["rev-parse", `${merged}^`])).toBe(remoteMain);

      expect(await fixture.publish()).toMatchObject({ status: "closed" });
      expect(runGit(fixture.bareRemote, ["rev-parse", "main"])).toBe(merged);
    },
    // Clones, a worktree, a merge, and a push run dozens of Git processes.
    20_000,
  );

  test.each(["merge_commit", "squash", "rebase"] as const)(
    "%s is undone when the remote advances before the push, and can run again",
    async (method) => {
      const fixture = await createMergeFixture();
      await fixture.addTaskWorktree();
      const beforeMerge = await fixture.pushMain("before-merge.txt");
      await fixture.merge(method);
      const remoteMain = await fixture.pushMain("before-push.txt");

      await expect(fixture.publish()).rejects.toThrow(
        "Your local main is back at its commit before the merge",
      );
      expect(runGit(fixture.repo, ["rev-parse", "HEAD"])).toBe(beforeMerge);
      expect(runGit(fixture.repo, ["status", "--porcelain"])).toBe("");
      expect(fixture.snapshot().directMerge).toBeUndefined();

      expect(await fixture.merge(method)).toMatchObject({ outcome: "completed" });
      expect(await fixture.publish()).toMatchObject({ status: "closed" });
      expect(runGit(fixture.bareRemote, ["diff", "--name-only", remoteMain, "main"])).toBe(
        "task.txt",
      );
    },
    // Two merges and two pushes run dozens of Git processes.
    20_000,
  );

  test.each([
    {
      name: "uncommitted changes",
      message: "Stash or discard the uncommitted changes",
      change: (repo: string) => writeFile(path.join(repo, "task.txt"), "local edit\n"),
    },
    {
      name: "a staged edit that the file no longer shows",
      message: "Stash or discard the uncommitted changes",
      change: async (repo: string) => {
        await writeFile(path.join(repo, "README.md"), "staged edit\n");
        runGit(repo, ["add", "README.md"]);
        runGit(repo, ["restore", "--source=HEAD", "--worktree", "README.md"]);
      },
    },
    {
      name: "a later commit",
      message: "cannot confirm that the current target retains",
      change: (repo: string) => commitFile(repo, "later.txt", "later\n", "Later work"),
    },
  ])(
    "keeps $name of the checkout when the remote advances before the push",
    async ({ change, message }) => {
      const fixture = await createMergeFixture();
      await fixture.addTaskWorktree();
      await fixture.merge("squash");
      await change(fixture.repo);
      await fixture.pushMain("before-push.txt");
      runGit(fixture.repo, ["fetch", "origin"]);
      const before = fixture.snapshot();

      await expect(fixture.publish()).rejects.toThrow(message);
      expect(fixture.snapshot()).toEqual(before);
    },
    20_000,
  );

  test.each([false, true])(
    "closes a task whose merge the user already pushed when the remote has newer commits, pulled=%s",
    async (pulled) => {
      const fixture = await createMergeFixture();
      await fixture.addTaskWorktree();
      await fixture.merge("squash");
      runGit(fixture.repo, ["push", "origin", "main"]);
      const remoteMain = await fixture.pushMain("after-push.txt");
      if (pulled) runGit(fixture.repo, ["pull", "--ff-only", "origin", "main"]);
      const before = fixture.snapshot().main;

      expect(await fixture.publish()).toMatchObject({ status: "closed" });
      expect(fixture.snapshot().main).toBe(before);
      expect(runGit(fixture.bareRemote, ["rev-parse", "main"])).toBe(remoteMain);
    },
    20_000,
  );

  test("keeps a merge that one of two destinations got when the other advances", async () => {
    const fixture = await createMergeFixture();
    const { repo, bareRemote } = fixture;
    await fixture.addTaskWorktree();
    const mirror = addPushMirror(fixture);
    await fixture.merge("squash");
    runGit(bareRemote, ["config", "receive.hideRefs", "refs/heads/main"]);
    await expect(fixture.publish()).rejects.toThrow("The destination refused publication");
    runGit(bareRemote, ["config", "--unset", "receive.hideRefs"]);
    await fixture.pushMain("after-push.txt");
    runGit(repo, ["fetch", "origin"]);
    const before = fixture.snapshot();

    await expect(fixture.publish()).rejects.toThrow("The destination refused publication");
    expect(fixture.snapshot()).toEqual(before);
    expect(runGit(mirror, ["rev-parse", "main"])).toBe(before.main);
  }, 20_000);

  test("keeps a merge that the user pushed only to another destination", async () => {
    const fixture = await createMergeFixture();
    await fixture.addTaskWorktree();
    const mirror = addPushMirror(fixture);
    await fixture.merge("squash");
    runGit(fixture.repo, ["push", mirror, "main"]);
    await fixture.pushMain("after-push.txt");
    const { main } = fixture.snapshot();

    await expect(fixture.publish()).rejects.toThrow("The destination refused publication");
    expect(fixture.snapshot().main).toBe(main);
    expect(fixture.snapshot().directMerge).toBeDefined();
  }, 20_000);

  test("still pushes to a destination that the user did not push to", async () => {
    const fixture = await createMergeFixture();
    await fixture.addTaskWorktree();
    const mirror = addPushMirror(fixture);
    await fixture.merge("squash");
    runGit(fixture.repo, ["push", fixture.bareRemote, "main"]);
    await fixture.pushMain("after-push.txt");

    await expect(fixture.publish()).rejects.toThrow("The destination refused publication");
    expect(fixture.snapshot().directMerge).toBeDefined();
    expect(runGit(mirror, ["rev-parse", "main"])).toBe(fixture.snapshot().main);
  }, 20_000);

  test("keeps the commits of a local target that is only ahead", async () => {
    const fixture = await createMergeFixture();
    await fixture.addTaskWorktree();
    runGit(fixture.repo, ["switch", "main"]);
    const localMain = await commitFile(fixture.repo, "local.txt", "local\n", "Local work");

    expect(await fixture.merge("squash")).toMatchObject({ outcome: "completed" });
    expect(runGit(fixture.repo, ["rev-parse", "main^"])).toBe(localMain);
  }, 20_000);

  test.each(["merge_commit", "squash", "rebase"] as const)(
    "%s merges the branches when tags have the same names",
    async (method) => {
      const fixture = await createMergeFixture();
      const { repo } = fixture;
      await fixture.addTaskWorktree();
      const remoteMain = await fixture.pushMain("after-task.txt");
      runGit(repo, ["fetch", "origin"]);
      const unrelated = ["commit-tree", "-p", remoteMain, "-m", "Unrelated", "develop^{tree}"];
      runGit(repo, ["tag", "main", runGit(repo, unrelated)]);
      runGit(repo, ["tag", sourceBranch, "develop"]);

      expect(await fixture.merge(method)).toMatchObject({ outcome: "completed" });
      expect(await fixture.publish()).toMatchObject({ status: "closed" });
      const published = runGit(fixture.bareRemote, ["rev-parse", "refs/heads/main"]);
      expect(runGit(repo, ["diff", "--name-only", remoteMain, published])).toBe("task.txt");
      expect(runGit(repo, ["log", "-1", "--format=%B", published])).toBe(
        {
          merge_commit: `Merge branch '${sourceBranch}'`,
          squash: "Squash task",
          rebase: "Task work",
        }[method],
      );
    },
    // Clones, a worktree, a merge, and a push run dozens of Git processes.
    20_000,
  );

  test("merges into the target when a local branch has the name of its tracking branch", async () => {
    const fixture = await createMergeFixture();
    await fixture.addTaskWorktree();
    runGit(fixture.repo, ["branch", "origin/main", "develop"]);
    const sameName = runGit(fixture.repo, ["rev-parse", "refs/heads/origin/main"]);
    const remoteMain = await fixture.pushMain("remote.txt");

    expect(await fixture.merge("squash")).toMatchObject({ outcome: "completed" });
    expect(runGit(fixture.repo, ["rev-parse", "refs/heads/main^"])).toBe(remoteMain);
    expect(runGit(fixture.repo, ["rev-parse", "refs/heads/origin/main"])).toBe(sameName);
    expect(await fixture.publish()).toMatchObject({ status: "closed" });
  }, 20_000);

  test("merges after the remote restores a deleted target that a fetch pruned", async () => {
    const fixture = await createMergeFixture();
    await fixture.addTaskWorktree();
    const remoteMain = runGit(fixture.bareRemote, ["rev-parse", "main"]);
    runGit(fixture.bareRemote, ["update-ref", "-d", "refs/heads/main"]);
    runGit(fixture.repo, ["fetch", "--prune", "origin"]);
    await expect(fixture.merge("rebase")).rejects.toThrow("origin has no branch main");

    runGit(fixture.bareRemote, ["update-ref", "refs/heads/main", remoteMain]);
    expect(await fixture.merge("rebase")).toMatchObject({ outcome: "completed" });
    expect(await fixture.publish()).toMatchObject({ status: "closed" });
  }, 20_000);

  test.each([
    {
      name: "the local and remote targets diverged",
      message: "the local branch main and origin/main have diverged",
      arrange: divergeMain,
    },
    {
      name: "the checkout has uncommitted changes",
      message: "has uncommitted changes",
      arrange: async ({ repo, pushMain }: MergeFixture) => {
        await pushMain("remote.txt");
        await writeFile(path.join(repo, "develop.txt"), "unsaved\n");
      },
    },
    {
      name: "the fetch fails",
      message: "could not fetch origin/main",
      arrange: ({ bareRemote }: MergeFixture) => rename(bareRemote, `${bareRemote}-offline`),
    },
    {
      name: "the remote deleted the target",
      message: "origin has no branch main",
      arrange: async ({ bareRemote }: MergeFixture) => {
        runGit(bareRemote, ["update-ref", "-d", "refs/heads/main"]);
      },
    },
    {
      name: "another worktree has the target checked out",
      message: "could not check out and update the local branch main",
      arrange: async ({ repo, pushMain }: MergeFixture) => {
        runGit(repo, ["worktree", "add", `${repo}-main`, "main"]);
        await pushMain("remote.txt");
      },
    },
    {
      name: "the fetch config would overwrite the local commits of a diverged target",
      message: "the local branch main and origin/main have diverged",
      arrange: (fixture: MergeFixture) => {
        runGit(fixture.repo, [
          "config",
          "--add",
          "remote.origin.fetch",
          "+refs/heads/main:refs/heads/main",
        ]);
        return divergeMain(fixture);
      },
    },
  ])(
    "changes nothing when $name",
    async ({ arrange, message }) => {
      const fixture = await createMergeFixture();
      await fixture.addTaskWorktree();
      await arrange(fixture);
      const before = fixture.snapshot();

      await expect(fixture.merge("rebase")).rejects.toThrow(message);
      expect(fixture.snapshot()).toEqual(before);
    },
    20_000,
  );
});
