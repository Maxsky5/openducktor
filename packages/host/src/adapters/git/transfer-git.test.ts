import { onTestFinished, test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import type { TransferGit } from "@openducktor/contracts/runner-link";
import {
  chmod,
  mkdir,
  mkdtemp,
  unlink,
  readFile,
  stat,
  writeFile,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { transferGit as git } from "./transfer-git";

// These end-to-end transfers start 90 or more Git processes and can exceed five seconds on Windows CI.
const gitRoundTripTimeout = 15_000;
const run = Effect.runPromise;
const command = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "maintenance.auto=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();
const clone = (root: string, source: string, target: string) =>
  command(root, "clone", "--no-local", "-q", source, target);
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "transfer-"));
  const source = join(root, "source"),
    target = join(root, "target"),
    folder = join(root, "new");

  onTestFinished(() => rm(root, { recursive: true, force: true }));
  command(root, "init", "-q", "-b", "task", source);
  await writeFile(join(source, ".gitignore"), ".env\n");
  await writeFile(join(source, "a"), "initial");
  await writeFile(join(source, "local"), "initial");
  await writeFile(join(source, "old"), "old name");
  command(source, "add", ".");

  command(source, "commit", "-qm", "initial");
  return { root, source, target, folder };
}
async function relay(
  source: string,
  target: string,
  move: string,
  snapshot: TransferGit,
  endDelayMs = 0,
) {
  const chunks: Buffer[] = [];
  const { signal } = new AbortController();
  await git.send(
    source,
    snapshot,
    await run(git.tips(target)),
    async (b) => {
      chunks.push(b);
    },
    signal,
  );
  await git.receive(
    target,
    move,
    snapshot,
    (async function* () {
      yield* chunks;
      if (endDelayMs) await Bun.sleep(endDelayMs);
    })(),
    signal,
  );
}

test("parallel Git reads under Node finish even when Git exits before it reads stdin", async () => {
  const { source } = await fixture();
  const moduleUrl = new URL("./transfer-git-command.ts", import.meta.url).href;
  const output = execFileSync(
    "node",
    [
      "--input-type=module",
      "-e",
      `import { run } from ${JSON.stringify(moduleUrl)};
       const reads = Array.from({ length: 8 }, () => run(".", ["rev-parse", "HEAD"]));
       console.log(JSON.stringify(await Promise.all(reads)));`,
    ],
    { cwd: source, encoding: "utf8" },
  );
  expect(JSON.parse(output)).toEqual(Array(8).fill(command(source, "rev-parse", "HEAD")));
});

test(
  "relays a detached HEAD with separate staged, working and untracked bytes without changing the source",
  async () => {
    const { root, source, target, folder } = await fixture();
    clone(root, source, target);
    command(source, "switch", "--detach", "-q");
    await writeFile(join(source, "a"), "staged");
    command(source, "add", "a");
    await writeFile(join(source, "a"), "working");
    await writeFile(join(source, "binary"), Buffer.from([0, 255]));
    await writeFile(join(source, ".env"), "source");
    command(source, "mv", "old", "new");
    command(source, "rm", "-q", "--cached", "local");
    await writeFile(join(source, "local"), "private");
    await writeFile(join(source, ".gitignore"), ".env\nlocal\n");
    const index = await readFile(join(source, ".git/index"));
    const move = crypto.randomUUID();
    const snapshot = await run(git.capture(source, move, "task"));
    expect(await readFile(join(source, ".git/index"))).toEqual(index);
    expect(snapshot.attached).toBe(false);
    // The runner can receive the pack trailer before the end of the network stream.
    await relay(source, target, move, snapshot, 250);
    await run(git.create(target, folder, snapshot.head, null));
    await writeFile(join(folder, ".env"), "target");
    await writeFile(join(folder, "a"), "setup");
    await run(git.restore(folder, snapshot));
    expect(command(folder, "show", ":a")).toBe("staged");
    expect(await readFile(join(folder, "a"), "utf8")).toBe("working");
    expect(await readFile(join(folder, "binary"))).toEqual(Buffer.from([0, 255]));
    expect(await readFile(join(folder, ".env"), "utf8")).toBe("target");
    expect(await readFile(join(folder, "new"), "utf8")).toBe("old name");
    await expect(readFile(join(folder, "local"))).rejects.toMatchObject({ code: "ENOENT" });
    await run(git.verify(source, move, snapshot));
    await writeFile(join(source, "a"), "late");
    await expect(run(git.verify(source, move, snapshot))).rejects.toThrow("a");
    for (const dir of [source, target]) {
      await run(git.clear(dir, move));
      expect(command(dir, "for-each-ref", "refs/odt")).toBe("");
    }
  },
  gitRoundTripTimeout,
);

test("restores a file replaced by a directory with staged and later edits", async () => {
  const { root, source, target, folder } = await fixture();
  clone(root, source, target);
  await unlink(join(source, "a"));
  await mkdir(join(source, "a"));
  await writeFile(join(source, "a/part"), "staged");
  command(source, "add", "-A", "a");
  await writeFile(join(source, "a/part"), "working");
  await writeFile(join(source, "a/extra"), "untracked");
  const move = crypto.randomUUID();
  const state = await run(git.capture(source, move));
  await relay(source, target, move, state);
  await run(git.create(target, folder, state.head, null));
  await run(git.restore(folder, state));
  expect(command(folder, "show", ":a/part")).toBe("staged");
  expect(await readFile(join(folder, "a/part"), "utf8")).toBe("working");
  expect(command(folder, "ls-files", "--others")).toBe("a/extra");
  expect(await readFile(join(folder, "a/extra"), "utf8")).toBe("untracked");
});

test.each(["staged", "unstaged"])(
  "restores a tracked directory replaced by a file (%s)",
  async (stateOfFile) => {
    const { root, source, target, folder } = await fixture();
    await mkdir(join(source, "dir/sub"), { recursive: true });
    await writeFile(join(source, "dir/sub/file"), "original");
    command(source, "add", "dir");
    command(source, "commit", "-qm", "add directory");
    clone(root, source, target);
    await rm(join(source, "dir"), { recursive: true });
    await writeFile(join(source, "dir"), "replacement");
    if (stateOfFile === "staged") command(source, "add", "-A", "dir");
    const move = crypto.randomUUID();
    const state = await run(git.capture(source, move));
    await relay(source, target, move, state);
    await run(git.create(target, folder, state.head, null));
    if (stateOfFile === "staged") {
      await writeFile(join(folder, "dir/setup"), "target only");
      await expect(run(git.restore(folder, state))).rejects.toThrow("nonempty directory dir");
      expect(await readFile(join(folder, "dir/setup"), "utf8")).toBe("target only");
      await unlink(join(folder, "dir/setup"));
    }
    await run(git.restore(folder, state));
    expect(command(folder, "ls-files", "--", "dir")).toBe(
      stateOfFile === "staged" ? "dir" : "dir/sub/file",
    );
    expect(await readFile(join(folder, "dir"), "utf8")).toBe("replacement");
  },
);

test("restoration refuses to follow a setup symlink outside the worktree", async () => {
  const { root, source, target, folder } = await fixture();
  clone(root, source, target);
  await mkdir(join(source, "dir"));
  await writeFile(join(source, "dir/a"), "replacement");
  const move = crypto.randomUUID();
  const state = await run(git.capture(source, move));
  await relay(source, target, move, state);
  await run(git.create(target, folder, state.head, null));
  await symlink(source, join(folder, "dir"), "junction");
  await expect(run(git.restore(folder, state))).rejects.toThrow("Unsafe parent of dir/a");
  expect(await readFile(join(source, "a"), "utf8")).toBe("initial");
});

test("capture keeps a staged executable bit when the filesystem cannot report it", async () => {
  const { source } = await fixture();
  command(source, "config", "core.filemode", "false");
  command(source, "update-index", "--chmod=+x", "a");
  await writeFile(join(source, "a"), "changed after staging");
  const state = await run(git.capture(source, crypto.randomUUID()));
  expect(command(source, "ls-tree", state.indexCommit, "a")).toStartWith("100755 ");
  expect(command(source, "ls-tree", state.worktreeCommit, "a")).toStartWith("100755 ");
  expect(command(source, "show", state.worktreeCommit + ":a")).toBe("changed after staging");
});

test("capture keeps a tracked link and its edited target when Git checks links out as files", async () => {
  const { source } = await fixture();
  command(source, "config", "core.symlinks", "false");
  const original = command(source, "rev-parse", "HEAD:a");
  command(source, "update-index", "--add", "--cacheinfo", "120000," + original + ",link");
  await writeFile(join(source, "link"), "local");
  const state = await run(git.capture(source, crypto.randomUUID()));
  command(source, "add", "link");
  expect(command(source, "ls-tree", state.indexCommit, "link")).toStartWith(
    "120000 blob " + original,
  );
  expect(command(source, "ls-tree", state.worktreeCommit, "link")).toBe(
    command(source, "ls-tree", command(source, "write-tree"), "link"),
  );
  expect(command(source, "show", state.worktreeCommit + ":link")).toBe("local");
});

test(
  "moves tracked edits hidden from Git and detects later edits before source cleanup",
  async () => {
    const { root, source, target, folder } = await fixture();
    clone(root, source, target);
    command(source, "update-index", "--assume-unchanged", "local");
    command(source, "update-index", "--skip-worktree", "a", "old");
    await writeFile(join(source, "local"), "hidden edit");
    await writeFile(join(source, "a"), "skipped edit");
    await unlink(join(source, "old"));
    if (process.platform !== "win32") await chmod(join(source, "local"), 0o755);
    const index = await readFile(join(source, ".git/index"));
    const move = crypto.randomUUID();
    const state = await run(git.capture(source, move));
    await relay(source, target, move, state);
    await run(git.create(target, folder, state.head, null));
    await run(git.restore(folder, state));
    expect(command(folder, "diff", "--cached", "--name-only")).toBe("");
    expect(await readFile(join(folder, "local"), "utf8")).toBe("hidden edit");
    expect(await readFile(join(folder, "a"), "utf8")).toBe("skipped edit");
    expect(await readFile(join(folder, "old"), "utf8")).toBe("old name");
    if (process.platform !== "win32")
      expect((await stat(join(folder, "local"))).mode & 0o100).toBe(0o100);
    await run(git.verify(source, move, state));
    await writeFile(join(source, "local"), "second edit");
    await expect(run(git.verify(source, move, state))).rejects.toThrow("local");
    expect(await readFile(join(source, ".git/index"))).toEqual(index);
  },
  gitRoundTripTimeout,
);

test(
  "blocks intent to add without rejecting an empty staged file with later edits",
  async () => {
    const { root, source, target, folder } = await fixture();
    clone(root, source, target);
    const path = join(source, "config.txt");
    await writeFile(path, "working");
    command(source, "add", "-N", "config.txt");
    const index = await readFile(join(source, ".git/index"));
    const move = crypto.randomUUID();
    await expect(run(git.capture(source, move))).rejects.toThrow(/git add -N.*config\.txt/);
    expect(await readFile(join(source, ".git/index"))).toEqual(index);
    await unlink(path);
    await expect(run(git.capture(source, move))).rejects.toThrow("config.txt");
    await writeFile(path, "");
    command(source, "add", "config.txt");
    await writeFile(path, "working");
    const state = await run(git.capture(source, move));
    await relay(source, target, move, state);
    await run(git.create(target, folder, state.head, null));
    await run(git.restore(folder, state));
    expect(command(folder, "show", ":config.txt")).toBe("");
    expect(await readFile(join(folder, "config.txt"), "utf8")).toBe("working");
    command(source, "restore", "--staged", "config.txt");
    command(source, "add", "-N", "config.txt");
    await expect(run(git.verify(source, move, state))).rejects.toThrow("config.txt");
  },
  gitRoundTripTimeout,
);

test(
  "the target needs LFS objects for HEAD, staging and working files independently",
  async () => {
    const { root, source, target, folder } = await fixture();
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const pointer = (value: string) =>
      "version https://git-lfs.github.com/spec/v1\noid sha256:" +
      hash(value) +
      "\nsize " +
      Buffer.byteLength(value) +
      "\n";
    const put = async (value: string, content = value) => {
      const oid = hash(value);
      const dir = join(target, ".git", "media", "objects", oid.slice(0, 2), oid.slice(2, 4));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, oid), content);
    };
    await writeFile(join(source, "committed.bin"), pointer("head"));
    command(source, "add", "committed.bin");
    command(source, "commit", "-qm", "pointer");
    clone(root, source, target);
    command(target, "config", "lfs.storage", "media");
    await writeFile(join(source, "edited.bin"), pointer("staged"));
    await writeFile(join(source, "deleted.bin"), pointer("removed"));
    command(source, "add", "edited.bin", "deleted.bin");
    await writeFile(join(source, "edited.bin"), "later bytes");
    await unlink(join(source, "deleted.bin"));
    await writeFile(join(source, "working.bin"), pointer("working"));
    const move = crypto.randomUUID();
    const state = await run(git.capture(source, move));
    await relay(source, target, move, state);
    await expect(run(git.checkContent(target, state))).rejects.toThrow("committed.bin");
    await put("head");
    await put("working");
    await put("staged", "broken");
    await expect(run(git.checkContent(target, state))).rejects.toThrow("edited.bin");
    await put("staged");
    await expect(run(git.checkContent(target, state))).rejects.toThrow("deleted.bin");
    await put("removed");
    await run(git.checkContent(target, state));
    await run(git.create(target, folder, state.head, null));
    await run(git.restore(folder, state));
    expect(command(folder, "show", ":edited.bin")).toBe(pointer("staged").trim());
    expect(command(folder, "show", ":deleted.bin")).toBe(pointer("removed").trim());
    expect(await readFile(join(folder, "edited.bin"), "utf8")).toBe("later bytes");
    await expect(readFile(join(folder, "deleted.bin"))).rejects.toMatchObject({ code: "ENOENT" });
    await put("working", "corrupt");
    await expect(run(git.checkContent(target, state))).rejects.toThrow("working.bin");
  },
  gitRoundTripTimeout,
);

test(
  "a clean submodule keeps its commit and unrelated edits, but missing commits and local changes block the move",
  async () => {
    const { root, source, target, folder } = await fixture();
    const lib = join(root, "library");
    clone(root, source, lib);
    const local = ["-c", "protocol.file.allow=always", "submodule"];
    command(source, ...local, "add", "-q", "--name", "library", lib, "vendor/lib");
    command(source, "commit", "-qm", "add library");
    clone(root, source, target);
    const move = crypto.randomUUID();
    await writeFile(join(source, "a"), "local edit");
    const state = await run(git.capture(source, move));
    await relay(source, target, move, state);
    await expect(run(git.checkContent(target, state))).rejects.toThrow("vendor/lib");
    command(target, ...local, "update", "--init", "--quiet");
    await run(git.checkContent(target, state));
    await run(git.create(target, folder, state.head, null));
    await run(git.restore(folder, state));
    expect(command(folder, "rev-parse", ":vendor/lib")).toBe(command(lib, "rev-parse", "HEAD"));
    expect(await readFile(join(folder, "a"), "utf8")).toBe("local edit");
    await run(git.fingerprint(folder, move));
    await writeFile(join(folder, "vendor/lib/loose"), "local data");
    await expect(run(git.fingerprint(folder, move))).rejects.toThrow("vendor/lib");
    command(source, "update-index", "--assume-unchanged", "vendor/lib");
    await expect(run(git.verify(source, move, state))).rejects.toThrow("vendor/lib");
    command(source, "update-index", "--no-assume-unchanged", "vendor/lib");
    command(source, "config", "submodule.library.ignore", "all");
    command(source, "config", "status.showUntrackedFiles", "no");
    await writeFile(join(source, "vendor/lib/extra"), "unsaved");
    await expect(run(git.verify(source, move, state))).rejects.toThrow("vendor/lib");
    await unlink(join(source, "vendor/lib/extra"));
    await writeFile(join(source, "vendor/lib/a"), "changed");
    await expect(run(git.capture(source, crypto.randomUUID()))).rejects.toThrow("vendor/lib");
  },
  gitRoundTripTimeout,
);

test("hidden edits inside an initialized submodule block capture and source removal", async () => {
  const { root, source } = await fixture();
  const lib = join(root, "library");
  clone(root, source, lib);
  command(source, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "vendor/lib");
  command(source, "commit", "-qm", "add library");
  const move = crypto.randomUUID();
  const state = await run(git.capture(source, move));
  const sub = join(source, "vendor/lib");
  command(sub, "update-index", "--assume-unchanged", "local");
  await writeFile(join(sub, "local"), "hidden");
  await expect(run(git.verify(source, move, state))).rejects.toThrow("vendor/lib/local");
  await expect(run(git.capture(source, crypto.randomUUID()))).rejects.toThrow("vendor/lib/local");
  command(sub, "update-index", "--no-assume-unchanged", "local");
  command(sub, "update-index", "--skip-worktree", "local");
  await expect(run(git.verify(source, move, state))).rejects.toThrow("vendor/lib/local");
});

test("unresolved index stages still block capture and name the file", async () => {
  const { source } = await fixture();
  const oid = command(source, "rev-parse", "HEAD:a");
  execFileSync("git", ["update-index", "--index-info"], {
    cwd: source,
    input: "100644 " + oid + " 2\tconflict.txt\n",
  });
  await expect(run(git.capture(source, crypto.randomUUID()))).rejects.toThrow("conflict.txt");
});
