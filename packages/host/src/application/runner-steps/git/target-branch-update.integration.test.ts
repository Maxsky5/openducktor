import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { GitTargetBranch } from "@openducktor/contracts";
import { createGitCliAdapter } from "../../../adapters/git/git-cli-adapter";
import { HostOperationError } from "../../../effect/host-errors";
import type { MachineGitPort } from "../../../ports/git-port";
import type { TryGuard } from "../../../ports/operation-guard-port";
import {
  gitFixtureCommand,
  gitFixtureEnv,
  runFixtureGit,
} from "../../../test-support/git-repository-fixture";
import { removeTestDirectory } from "../../../test-support/temp-directory";
import { createRemoteFetchService } from "../../git/remote-fetch-service";
import { createTargetBranchUpdates } from "./target-branch-update";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await removeTestDirectory(root);
});

const ORIGIN_MAIN = { remote: "origin", branch: "main" };

/** A clone that is one commit behind `origin/main`. */
const createBehindClone = async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-branch-update-")));
  roots.push(root);
  const origin = path.join(root, "origin");
  const checkout = path.join(root, "checkout");
  const commit = async (repo: string, file: string, content: string) => {
    await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await writeFile(path.join(repo, file), content);
    runFixtureGit(repo, "add", "-f", file);
    runFixtureGit(repo, "commit", "-q", "-m", file);
    return runFixtureGit(repo, "rev-parse", "HEAD");
  };
  runFixtureGit(root, "init", "-q", "-b", "main", origin);
  await commit(origin, ".gitignore", "*.local\nbuild/\n");
  runFixtureGit(root, "clone", "-q", origin, checkout);
  const remoteOid = await commit(origin, "new.txt", "new\n");
  return { root, origin, checkout, remoteOid, commit };
};
type Clone = Awaited<ReturnType<typeof createBehindClone>>;

const createUpdates = (options: { git?: Partial<MachineGitPort>; tryGuard?: TryGuard } = {}) => {
  const git: MachineGitPort = {
    ...createGitCliAdapter({
      resolveCommand: () => Effect.succeed(gitFixtureCommand),
      readEnv: () => gitFixtureEnv,
    }),
    ...options.git,
  };
  const remoteFetch = createRemoteFetchService(git);
  const updates = createTargetBranchUpdates({
    git,
    remoteFetch,
    tryGuard: options.tryGuard ?? (() => Effect.succeed(true)),
  });
  return { git, remoteFetch, updates };
};

const update = (repoPath: string, targetBranch: GitTargetBranch = ORIGIN_MAIN) =>
  Effect.runPromise(createUpdates().updates.update({ repoPath, targetBranch }));

/** The branch, the index, the files, and the stash of a checkout, as bytes where Git keeps them. */
const readState = async (checkout: string) => ({
  head: await readFile(path.join(checkout, ".git", "HEAD"), "utf8"),
  refs: runFixtureGit(checkout, "for-each-ref", "refs/heads", "refs/stash"),
  index: await readFile(path.join(checkout, ".git", "index"), "base64"),
  status: runFixtureGit(checkout, "--no-optional-locks", "status", "--porcelain", "--ignored"),
});

describe("target branch update (real Git)", () => {
  test("moves the checked-out branch to the fetched commit, then reports it as current", async () => {
    const { checkout, remoteOid } = await createBehindClone();

    expect(await update(checkout)).toEqual({
      outcome: "updated",
      branch: "main",
      commitOid: remoteOid,
    });
    expect(runFixtureGit(checkout, "rev-parse", "HEAD")).toBe(remoteOid);
    // Git for Windows writes CRLF line ends.
    expect((await readFile(path.join(checkout, "new.txt"), "utf8")).trim()).toBe("new");
    expect(runFixtureGit(checkout, "status", "--porcelain")).toBe("");
    expect(await update(checkout)).toEqual({ outcome: "up_to_date", branch: "main" });
  });

  test("follows the upstream of a local target, also with another name", async () => {
    const { checkout, remoteOid } = await createBehindClone();
    runFixtureGit(checkout, "branch", "-m", "main", "trunk");

    expect(await update(checkout, { branch: "trunk" })).toEqual({
      outcome: "updated",
      branch: "trunk",
      commitOid: remoteOid,
    });
  });

  test("follows the checked-out branch for the @{upstream} target", async () => {
    const { checkout } = await createBehindClone();

    expect(await update(checkout, { branch: "@{upstream}" })).toMatchObject({
      outcome: "updated",
      branch: "main",
    });
  });

  test("fetches a branch that the refspecs of the remote leave out", async () => {
    const { checkout, remoteOid } = await createBehindClone();
    runFixtureGit(
      checkout,
      "config",
      "remote.origin.fetch",
      "+refs/heads/other:refs/remotes/origin/other",
    );

    expect(await update(checkout)).toMatchObject({ outcome: "updated", commitOid: remoteOid });
  });

  test("fills a branch that has no commit yet", async () => {
    const { root, origin, remoteOid } = await createBehindClone();
    const empty = path.join(root, "empty");
    runFixtureGit(root, "init", "-q", "-b", "main", empty);
    runFixtureGit(empty, "remote", "add", "origin", origin);

    expect(await update(empty)).toMatchObject({ outcome: "updated", commitOid: remoteOid });
  });

  test.each<[string, (clone: Clone) => Promise<void>, RegExp]>([
    [
      "a merge with local changes",
      async ({ checkout, commit }) => {
        runFixtureGit(checkout, "checkout", "-q", "-b", "side");
        await commit(checkout, "side.txt", "side\n");
        runFixtureGit(checkout, "checkout", "-q", "main");
        runFixtureGit(checkout, "merge", "-q", "--no-ff", "--no-commit", "side");
      },
      /has an unfinished merge/,
    ],
    [
      "a bisect",
      async ({ checkout }) => {
        runFixtureGit(checkout, "bisect", "start");
      },
      /has an unfinished bisect/,
    ],
    [
      "a rebase",
      async ({ checkout, commit }) => {
        const base = runFixtureGit(checkout, "rev-parse", "HEAD");
        await commit(checkout, "same.txt", "ours\n");
        runFixtureGit(checkout, "checkout", "-q", "-b", "side", base);
        await commit(checkout, "same.txt", "theirs\n");
        runFixtureGit(checkout, "checkout", "-q", "main");
        expect(() => runFixtureGit(checkout, "rebase", "side")).toThrow();
      },
      /has an unfinished rebase/,
    ],
    [
      "another branch",
      async ({ checkout }) => {
        runFixtureGit(checkout, "checkout", "-q", "-b", "feature/x");
      },
      /is on the branch feature\/x\. Switch to main/,
    ],
    [
      "a detached HEAD",
      async ({ checkout }) => {
        runFixtureGit(checkout, "checkout", "-q", "--detach");
      },
      /No branch is checked out/,
    ],
    [
      "local commits before local changes",
      async ({ checkout, commit }) => {
        await commit(checkout, "one.txt", "1\n");
        await commit(checkout, "two.txt", "2\n");
        await writeFile(path.join(checkout, "untracked.txt"), "");
      },
      /main has 2 local commits that are not on origin\/main\. Pull and push them/,
    ],
    [
      "a modified file, with automatic stash on",
      async ({ checkout }) => {
        runFixtureGit(checkout, "config", "merge.autoStash", "true");
        await writeFile(path.join(checkout, ".gitignore"), "*.local\nbuild/\nchanged\n");
      },
      /uncommitted changes/,
    ],
    [
      "a staged file",
      async ({ checkout }) => {
        await writeFile(path.join(checkout, "staged.txt"), "staged\n");
        runFixtureGit(checkout, "add", "staged.txt");
      },
      /uncommitted changes/,
    ],
    [
      "an untracked file that Git status hides",
      async ({ checkout }) => {
        runFixtureGit(checkout, "config", "status.showUntrackedFiles", "no");
        await writeFile(path.join(checkout, "untracked.txt"), "untracked\n");
      },
      /uncommitted changes/,
    ],
    [
      "an ignored file at an added path",
      async ({ checkout, origin, commit }) => {
        await commit(origin, "settings.local", "remote\n");
        await writeFile(path.join(checkout, "settings.local"), "mine\n");
      },
      /would replace your file settings\.local,/,
    ],
    [
      "an ignored file where the update needs a folder",
      async ({ checkout, origin, commit }) => {
        await commit(origin, "data.local/value.txt", "remote\n");
        await writeFile(path.join(checkout, "data.local"), "mine\n");
      },
      /would replace your file data\.local,/,
    ],
    [
      "an ignored folder where the update needs a file",
      async ({ checkout, origin, commit }) => {
        await commit(origin, "build", "remote\n");
        await mkdir(path.join(checkout, "build"));
        await writeFile(path.join(checkout, "build", "output"), "mine\n");
      },
      /would replace your file build\/output,/,
    ],
  ])("keeps a checkout with %s", async (_name, prepare, message) => {
    const clone = await createBehindClone();
    await prepare(clone);
    const before = await readState(clone.checkout);

    const result = await update(clone.checkout);

    expect(result).toMatchObject({ outcome: "not_updated", branch: "main" });
    expect(result).toHaveProperty("message", expect.stringMatching(message));
    expect(await readState(clone.checkout)).toEqual(before);
  });

  test("names the submodule command when its last update left a submodule behind", async () => {
    const { root, origin, checkout, commit } = await createBehindClone();
    const library = path.join(root, "library");
    runFixtureGit(root, "init", "-q", "-b", "main", library);
    const pinLibrary = (oid: string) => {
      runFixtureGit(origin, "update-index", "--add", "--cacheinfo", `160000,${oid},lib`);
      runFixtureGit(origin, "commit", "-q", "-m", "lib");
    };
    pinLibrary(await commit(library, "lib.txt", "1\n"));
    await update(checkout);
    runFixtureGit(root, "clone", "-q", library, path.join(checkout, "lib"));
    expect(runFixtureGit(checkout, "status", "--porcelain")).toBe("");

    pinLibrary(await commit(library, "lib.txt", "2\n"));
    expect(await update(checkout)).toMatchObject({ outcome: "updated" });
    await commit(origin, "next.txt", "next\n");

    expect(await update(checkout)).toMatchObject({
      outcome: "not_updated",
      message: expect.stringContaining("Run `git submodule update`"),
    });
  });

  test("replaces a tracked folder with a file", async () => {
    const { checkout, origin, commit } = await createBehindClone();
    await commit(origin, "part/value.txt", "1\n");
    await update(checkout);
    runFixtureGit(origin, "rm", "-q", "-r", "part");
    await commit(origin, "part", "file\n");

    expect(await update(checkout)).toMatchObject({ outcome: "updated" });
  });

  test("reports a branch as current when it holds every remote commit, also with local work", async () => {
    const { checkout, commit } = await createBehindClone();
    await update(checkout);
    await commit(checkout, "local.txt", "local\n");
    await writeFile(path.join(checkout, "untracked.txt"), "");
    runFixtureGit(checkout, "checkout", "-q", "-b", "other");

    expect(await update(checkout)).toEqual({ outcome: "up_to_date", branch: "main" });
  });

  test("does not fetch for a local target without a remote branch", async () => {
    const { checkout, origin } = await createBehindClone();
    await rm(origin, { recursive: true });
    runFixtureGit(checkout, "branch", "--unset-upstream", "main");
    runFixtureGit(checkout, "branch", "follows-local", "main");
    runFixtureGit(checkout, "branch", "-u", "main", "follows-local");

    for (const branch of ["main", "follows-local"])
      expect(await update(checkout, { branch })).toMatchObject({
        outcome: "not_updated",
        branch,
        message: expect.stringContaining("has no remote branch"),
      });
  });

  test("never moves the branch after a failed fetch, also with an older fetched commit", async () => {
    const { checkout, origin } = await createBehindClone();
    runFixtureGit(checkout, "fetch", "-q");
    await rm(origin, { recursive: true });
    const before = await readState(checkout);

    expect(await update(checkout)).toMatchObject({
      outcome: "failed",
      branch: "main",
      message: expect.stringContaining("could not get the latest commits from origin"),
      details: expect.stringContaining("git fetch origin failed"),
    });
    expect(await readState(checkout)).toEqual(before);
  });

  test("asks for another target when the remote branch is gone", async () => {
    const { checkout, origin } = await createBehindClone();
    runFixtureGit(origin, "branch", "-m", "main", "renamed");

    expect(await update(checkout)).toMatchObject({
      outcome: "failed",
      message:
        "origin/main does not exist on the remote anymore. Choose another default target branch in the repository settings.",
    });
  });

  test.each([
    ["the target", "main", "message", "origin/main does not exist on the remote anymore."],
    ["another branch", "other", "details", "remote ref refs/heads/other"],
  ])("tells which branch is gone for exact refspecs: %s", async (_name, gone, field, text) => {
    const { checkout, origin } = await createBehindClone();
    runFixtureGit(origin, "branch", "other");
    runFixtureGit(checkout, "fetch", "-q");
    runFixtureGit(checkout, "config", "--unset-all", "remote.origin.fetch");
    for (const branch of ["main", "other"])
      runFixtureGit(
        checkout,
        "config",
        "--add",
        "remote.origin.fetch",
        `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
      );
    runFixtureGit(origin, "branch", "-m", gone, "renamed");
    const before = await readState(checkout);

    const result = await update(checkout);

    expect(result).toMatchObject({ outcome: "failed", branch: "main" });
    expect(result).toHaveProperty(field, expect.stringContaining(text));
    expect(await readState(checkout)).toEqual(before);
  });

  test("never updates the parent repository of a configured folder", async () => {
    const { checkout } = await createBehindClone();
    const nested = path.join(checkout, "build", "moved-repository");
    await mkdir(nested, { recursive: true });
    const before = await readState(checkout);

    expect(await update(nested)).toMatchObject({
      outcome: "failed",
      message: expect.stringContaining(`${nested} is not the top folder`),
    });
    expect(await readState(checkout)).toEqual(before);
  });

  test("moves a branch whose merge options ask for a squash", async () => {
    const { checkout, remoteOid } = await createBehindClone();
    runFixtureGit(checkout, "config", "branch.main.mergeOptions", "--squash");

    expect(await update(checkout)).toMatchObject({ outcome: "updated", commitOid: remoteOid });
    expect(runFixtureGit(checkout, "rev-parse", "HEAD")).toBe(remoteOid);
    expect(runFixtureGit(checkout, "status", "--porcelain")).toBe("");
  });

  test("names a folder that is missing or is not a repository", async () => {
    const { root } = await createBehindClone();
    for (const folder of [path.join(root, "missing"), root])
      expect(await update(folder)).toMatchObject({
        outcome: "failed",
        message: expect.stringContaining(folder),
      });
  });

  test.skipIf(process.platform === "win32")("runs the hooks of the repository", async () => {
    const { checkout } = await createBehindClone();
    const hook = path.join(checkout, ".git", "hooks", "post-merge");
    await mkdir(path.dirname(hook), { recursive: true });
    await writeFile(hook, '#!/bin/sh\ncat\necho ran > "$(git rev-parse --git-dir)/hook-ran"\n');
    await chmod(hook, 0o755);

    expect(await update(checkout)).toMatchObject({ outcome: "updated" });
    expect(await readFile(path.join(checkout, ".git", "hook-ran"), "utf8")).toBe("ran\n");
  });
});

describe("target branch update exclusion", () => {
  test("does nothing while another process has the checkout", async () => {
    const { checkout } = await createBehindClone();
    const keys: (readonly string[])[] = [];
    const { updates } = createUpdates({
      tryGuard: (key) => {
        keys.push(key);
        return Effect.succeed(false);
      },
      git: { fetchRemote: () => Effect.die("unexpected fetch") },
    });

    const result = await Effect.runPromise(
      updates.update({ repoPath: checkout, targetBranch: ORIGIN_MAIN }),
    );

    expect(result).toMatchObject({
      outcome: "not_updated",
      message: expect.stringContaining("Another OpenDucktor app"),
    });
    expect(keys).toEqual([["target-branch-update", checkout]]);
  });

  test("a cancel lets Git finish, and the next update waits for it", async () => {
    const { checkout, remoteOid } = await createBehindClone();
    const real = createUpdates().git;
    const started = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    const { updates } = createUpdates({
      git: {
        fastForwardUnattended: (repoPath, commitOid) =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(real.fastForwardUnattended(repoPath, commitOid)),
          ),
      },
    });
    const input = { repoPath: checkout, targetBranch: ORIGIN_MAIN };

    await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(updates.update(input));
        yield* Deferred.await(started);
        first.interruptUnsafe();
        const second = yield* Effect.forkChild(updates.update(input));
        yield* Effect.yieldNow;
        expect(second.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(release, undefined);
        expect(yield* Fiber.join(second)).toEqual({ outcome: "up_to_date", branch: "main" });
      }),
    );
    expect(runFixtureGit(checkout, "rev-parse", "HEAD")).toBe(remoteOid);
  });

  test("does not report an update when the user switched branches before the merge", async () => {
    const { checkout } = await createBehindClone();
    const before = runFixtureGit(checkout, "rev-parse", "main");
    const real = createUpdates().git;
    const { updates } = createUpdates({
      git: {
        fastForwardUnattended: (repoPath, commitOid) =>
          Effect.suspend(() => {
            runFixtureGit(checkout, "checkout", "-q", "-b", "feature");
            return real.fastForwardUnattended(repoPath, commitOid);
          }),
      },
    });

    const result = await Effect.runPromise(
      updates.update({ repoPath: checkout, targetBranch: ORIGIN_MAIN }),
    );

    expect(result).toMatchObject({
      outcome: "failed",
      branch: "main",
      message: expect.stringContaining("main did not get the new commits"),
    });
    expect(runFixtureGit(checkout, "rev-parse", "main")).toBe(before);
  });

  test("a shutdown stops an update that waits for its fetch", async () => {
    const { checkout } = await createBehindClone();
    const before = await readState(checkout);
    const fetching = Deferred.makeUnsafe<void>();
    const { updates, remoteFetch } = createUpdates({
      git: {
        fetchRemote: () => Deferred.succeed(fetching, undefined).pipe(Effect.andThen(Effect.never)),
      },
    });
    const input = { repoPath: checkout, targetBranch: ORIGIN_MAIN };

    await Effect.runPromise(
      Effect.gen(function* () {
        // The second update starts its own fetch after the fetches stopped.
        yield* Effect.forkChild(updates.update(input));
        yield* Effect.forkChild(updates.update(input));
        yield* Deferred.await(fetching);
        yield* remoteFetch.stop();
        yield* updates.shutdown();
      }),
    );
    expect(await readState(checkout)).toEqual(before);
  });

  test("a shutdown reports an update that does not end in 30 seconds", async () => {
    const { checkout } = await createBehindClone();
    const started = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    const { updates } = createUpdates({
      git: {
        fastForwardUnattended: () =>
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
      },
    });
    const running = Effect.runPromise(
      updates.update({ repoPath: checkout, targetBranch: ORIGIN_MAIN }),
    );
    await Effect.runPromise(Deferred.await(started));

    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const shutdown = yield* Effect.forkChild(Effect.flip(updates.shutdown()));
        yield* TestClock.adjust("30 seconds");
        return yield* Fiber.join(shutdown);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(failure).toBeInstanceOf(HostOperationError);
    await Effect.runPromise(Deferred.succeed(release, undefined));
    await running;
  });
});
