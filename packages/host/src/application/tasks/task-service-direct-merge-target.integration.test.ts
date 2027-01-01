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
    const oid = await commitFile(cloneA, fileName, "remote\n", `Add ${fileName}`);
    runGit(cloneA, ["push", "origin", "main"]);
    return oid;
  };
  const addTaskWorktree = async () => {
    const worktree = path.join(root, "task-1");
    runGit(repo, ["fetch", "origin"]);
    runGit(repo, ["worktree", "add", "--no-track", "-b", sourceBranch, worktree, "origin/main"]);
    await commitFile(worktree, "task.txt", "task\n", "Task work");
    return worktree;
  };
  const openService = (worktree: string) => {
    const git = createGitCliAdapter({
      resolveCommand: () => Effect.succeed(gitFixtureCommand),
      readEnv: () => gitFixtureEnv,
    });
    let directMerge: DirectMergeRecord | undefined;
    let current = task({ status: "human_review", targetBranch });
    const service = createTaskService({
      gitPort: git,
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
    const merge = (mergeMethod: GitMergeMethod) =>
      Effect.runPromise(
        service.directMerge({
          workspaceId: "repo",
          taskId: "task-1",
          input: {
            mergeMethod,
            removeWorktree: false,
            squashCommitMessage: "Squash task",
            expected: { taskStatus: "human_review", sourceBranch, targetBranch },
          },
        }),
      );
    /** Publishes the merge with the consent that the approval dialog sends. */
    const publish = async () => {
      if (!directMerge) throw new Error("The merge was not recorded.");
      const { sourceOid, remote, targetRef, endpoints } = await Effect.runPromise(
        git.readPublicationTarget({
          repoPath: repo,
          sourceRef: "refs/heads/main",
          remote: "origin",
          targetRef: "refs/heads/main",
        }),
      );
      return Effect.runPromise(
        service.completeDirectMerge({
          workspaceId: "repo",
          taskId: "task-1",
          removeWorktree: false,
          publicationConsent: {
            expectedMerge: directMerge,
            expectedPublication: {
              sourceOid,
              remote,
              targetRef,
              destinations: endpoints.map(({ identity, label }) => ({ identity, label })),
            },
          },
        }),
      );
    };
    return { merge, publish, recorded: () => directMerge };
  };
  const snapshot = (worktree: string) => ({
    main: runGit(repo, ["rev-parse", "refs/heads/main"]),
    checkout: runGit(repo, ["status", "--porcelain", "--branch"]),
    task: runGit(worktree, ["rev-parse", "HEAD"]),
    worktree: runGit(worktree, ["status", "--porcelain", "--branch"]),
  });
  return { bareRemote, repo, pushMain, addTaskWorktree, openService, snapshot };
};

describe("direct merge into a remote target (real Git)", () => {
  test.each(["merge_commit", "squash", "rebase"] as const)(
    "%s updates an old local target, so the merge can be pushed",
    async (method) => {
      const fixture = await createMergeFixture();
      await fixture.pushMain("before-task.txt");
      const worktree = await fixture.addTaskWorktree();
      const remoteMain = await fixture.pushMain("after-task.txt");
      const service = fixture.openService(worktree);

      expect(await service.merge(method)).toMatchObject({ outcome: "completed" });
      const merged = runGit(fixture.repo, ["rev-parse", "refs/heads/main"]);
      expect(runGit(fixture.repo, ["diff", "--name-only", remoteMain, merged])).toBe("task.txt");
      if (method !== "merge_commit")
        expect(runGit(fixture.repo, ["rev-parse", `${merged}^`])).toBe(remoteMain);

      expect(await service.publish()).toMatchObject({ status: "closed" });
      expect(runGit(fixture.bareRemote, ["rev-parse", "main"])).toBe(merged);
    },
    // Clones, a worktree, a merge, and a push run dozens of Git processes.
    20_000,
  );

  test.each(["merge_commit", "squash", "rebase"] as const)(
    "%s is undone when the remote advances before the push, and can run again",
    async (method) => {
      const fixture = await createMergeFixture();
      const worktree = await fixture.addTaskWorktree();
      const beforeMerge = await fixture.pushMain("before-merge.txt");
      const service = fixture.openService(worktree);
      await service.merge(method);
      const remoteMain = await fixture.pushMain("before-push.txt");

      await expect(service.publish()).rejects.toThrow("OpenDucktor undid the local merge");
      expect(runGit(fixture.repo, ["rev-parse", "HEAD"])).toBe(beforeMerge);
      expect(runGit(fixture.repo, ["status", "--porcelain"])).toBe("");
      expect(service.recorded()).toBeUndefined();

      expect(await service.merge(method)).toMatchObject({ outcome: "completed" });
      expect(await service.publish()).toMatchObject({ status: "closed" });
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
      name: "a later commit",
      message: "cannot confirm that the current target retains",
      change: (repo: string) => commitFile(repo, "later.txt", "later\n", "Later work"),
    },
  ])(
    "keeps $name of the checkout when the remote advances before the push",
    async ({ change, message }) => {
      const fixture = await createMergeFixture();
      const worktree = await fixture.addTaskWorktree();
      const service = fixture.openService(worktree);
      await service.merge("squash");
      await change(fixture.repo);
      await fixture.pushMain("before-push.txt");
      runGit(fixture.repo, ["fetch", "origin"]);
      const before = fixture.snapshot(worktree);

      await expect(service.publish()).rejects.toThrow(message);
      expect(fixture.snapshot(worktree)).toEqual(before);
      expect(service.recorded()).toBeDefined();
    },
    20_000,
  );

  test("keeps the commits of a local target that is only ahead", async () => {
    const fixture = await createMergeFixture();
    const worktree = await fixture.addTaskWorktree();
    runGit(fixture.repo, ["switch", "main"]);
    const localMain = await commitFile(fixture.repo, "local.txt", "local\n", "Local work");
    const service = fixture.openService(worktree);

    expect(await service.merge("squash")).toMatchObject({ outcome: "completed" });
    expect(runGit(fixture.repo, ["rev-parse", "main^"])).toBe(localMain);
  }, 20_000);

  test.each(["merge_commit", "squash", "rebase"] as const)(
    "%s merges the branches when tags have the same names",
    async (method) => {
      const fixture = await createMergeFixture();
      const { repo } = fixture;
      const worktree = await fixture.addTaskWorktree();
      const remoteMain = await fixture.pushMain("after-task.txt");
      runGit(repo, ["fetch", "origin"]);
      const unrelated = ["commit-tree", "-p", remoteMain, "-m", "Unrelated", "develop^{tree}"];
      runGit(repo, ["tag", "main", runGit(repo, unrelated)]);
      runGit(repo, ["tag", sourceBranch, "develop"]);
      const service = fixture.openService(worktree);

      expect(await service.merge(method)).toMatchObject({ outcome: "completed" });
      expect(await service.publish()).toMatchObject({ status: "closed" });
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
    const worktree = await fixture.addTaskWorktree();
    runGit(fixture.repo, ["branch", "origin/main", "develop"]);
    const sameName = runGit(fixture.repo, ["rev-parse", "refs/heads/origin/main"]);
    const remoteMain = await fixture.pushMain("remote.txt");
    const service = fixture.openService(worktree);

    expect(await service.merge("squash")).toMatchObject({ outcome: "completed" });
    expect(runGit(fixture.repo, ["rev-parse", "refs/heads/main^"])).toBe(remoteMain);
    expect(runGit(fixture.repo, ["rev-parse", "refs/heads/origin/main"])).toBe(sameName);
    expect(await service.publish()).toMatchObject({ status: "closed" });
  }, 20_000);

  test("merges after the remote restores a deleted target that a fetch pruned", async () => {
    const fixture = await createMergeFixture();
    const worktree = await fixture.addTaskWorktree();
    const service = fixture.openService(worktree);
    const remoteMain = runGit(fixture.bareRemote, ["rev-parse", "main"]);
    runGit(fixture.bareRemote, ["update-ref", "-d", "refs/heads/main"]);
    runGit(fixture.repo, ["fetch", "--prune", "origin"]);
    await expect(service.merge("rebase")).rejects.toThrow("origin has no branch main");

    runGit(fixture.bareRemote, ["update-ref", "refs/heads/main", remoteMain]);
    expect(await service.merge("rebase")).toMatchObject({ outcome: "completed" });
    expect(await service.publish()).toMatchObject({ status: "closed" });
  }, 20_000);

  test.each([
    {
      name: "the local and remote targets diverged",
      message: "the local branch main and origin/main have diverged",
      arrange: async ({ repo, pushMain }: Awaited<ReturnType<typeof createMergeFixture>>) => {
        runGit(repo, ["switch", "main"]);
        await commitFile(repo, "local.txt", "local\n", "Local work");
        runGit(repo, ["switch", "develop"]);
        await pushMain("remote.txt");
      },
    },
    {
      name: "the checkout has uncommitted changes",
      message: "has uncommitted changes",
      arrange: async ({ repo, pushMain }: Awaited<ReturnType<typeof createMergeFixture>>) => {
        await pushMain("remote.txt");
        await writeFile(path.join(repo, "develop.txt"), "unsaved\n");
      },
    },
    {
      name: "the fetch fails",
      message: "could not fetch origin/main",
      arrange: ({ bareRemote }: Awaited<ReturnType<typeof createMergeFixture>>) =>
        rename(bareRemote, `${bareRemote}-offline`),
    },
    {
      name: "the remote deleted the target",
      message: "origin has no branch main",
      arrange: async ({ bareRemote }: Awaited<ReturnType<typeof createMergeFixture>>) => {
        runGit(bareRemote, ["update-ref", "-d", "refs/heads/main"]);
      },
    },
    {
      name: "another worktree has the target checked out",
      message: "could not check out and update the local branch main",
      arrange: async ({ repo, pushMain }: Awaited<ReturnType<typeof createMergeFixture>>) => {
        runGit(repo, ["worktree", "add", `${repo}-main`, "main"]);
        await pushMain("remote.txt");
      },
    },
    {
      name: "the fetch config would overwrite the local commits of a diverged target",
      message: "the local branch main and origin/main have diverged",
      arrange: async ({ repo, pushMain }: Awaited<ReturnType<typeof createMergeFixture>>) => {
        runGit(repo, [
          "config",
          "--add",
          "remote.origin.fetch",
          "+refs/heads/main:refs/heads/main",
        ]);
        runGit(repo, ["switch", "main"]);
        await commitFile(repo, "local.txt", "local\n", "Local work");
        runGit(repo, ["switch", "develop"]);
        await pushMain("remote.txt");
      },
    },
    {
      name: "the tracking ref holds another remote branch",
      message: "maps refs/heads/beta to refs/remotes/origin/main",
      arrange: async ({ repo, pushMain }: Awaited<ReturnType<typeof createMergeFixture>>) => {
        runGit(repo, [
          "config",
          "remote.origin.fetch",
          "+refs/heads/beta:refs/remotes/origin/main",
        ]);
        await pushMain("remote.txt");
      },
    },
  ])(
    "changes nothing when $name",
    async ({ arrange, message }) => {
      const fixture = await createMergeFixture();
      const worktree = await fixture.addTaskWorktree();
      await arrange(fixture);
      const before = fixture.snapshot(worktree);
      const service = fixture.openService(worktree);

      await expect(service.merge("rebase")).rejects.toThrow(message);
      expect(fixture.snapshot(worktree)).toEqual(before);
      expect(service.recorded()).toBeUndefined();
    },
    20_000,
  );
});
