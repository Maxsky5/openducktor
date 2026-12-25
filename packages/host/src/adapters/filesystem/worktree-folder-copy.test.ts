import * as fsp from "node:fs/promises";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { createWorktreeFileAdapter } from "./worktree-file-adapter";

const isWindows = process.platform === "win32";
let root: string;
let repo: string;
let worktree: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-folder-copy-")));
  repo = path.join(root, "repo");
  worktree = path.join(root, "worktree");
  await mkdir(repo);
  await mkdir(worktree);
});
afterEach(() => removeTestDirectory(root));

const write = async (file: string, content: string, mode = 0o644) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  await utimes(file, 1_600_000_000, 1_600_000_000);
  await chmod(file, mode);
};
const copy = (...paths: string[]) =>
  createWorktreeFileAdapter().copyConfiguredPaths(repo, worktree, paths);
/** The path, type, mode, modification time, and content of each entry below a folder. */
const describeTree = async (folder: string): Promise<string[]> => {
  const names = await readdir(folder, { recursive: true });
  return Promise.all(
    names.sort().map(async (name) => {
      const entry = path.join(folder, name);
      const stats = await lstat(entry);
      if (stats.isSymbolicLink()) return `${name} link ${await readlink(entry)}`;
      const mode = (stats.mode & 0o7777).toString(8);
      if (stats.isDirectory()) return `${name} folder ${mode}`;
      return `${name} file ${mode} ${stats.mtimeMs} ${await readFile(entry, "utf8")}`;
    }),
  );
};

describe("the copy of a configured folder", () => {
  test("gives the same tree as one recursive copy", async () => {
    const source = path.join(repo, "deps");
    await write(path.join(source, "index.js"), "index");
    await write(path.join(source, "bin", "run.sh"), "run", 0o755);
    await write(path.join(source, "private", "key"), "key", 0o600);
    await write(path.join(source, "locked", "nested", "read-only"), "locked", 0o444);
    await mkdir(path.join(source, "empty", "deep"), { recursive: true });
    await symlink("../bin/run.sh", path.join(source, "private", "current"));
    await chmod(path.join(source, "private"), 0o700);
    await chmod(path.join(source, "locked"), 0o555);
    const expected = path.join(root, "expected");
    await cp(source, expected, {
      preserveTimestamps: true,
      recursive: true,
      verbatimSymlinks: true,
    });

    try {
      await Effect.runPromise(copy("deps"));

      expect(await describeTree(path.join(worktree, "deps"))).toEqual(await describeTree(expected));
    } finally {
      // The cleanup cannot remove an entry of a read-only folder.
      for (const folder of [source, expected, path.join(worktree, "deps")])
        await chmod(path.join(folder, "locked"), 0o755);
    }
  });

  test("replaces the files of the worktree and keeps the files that only the worktree has", async () => {
    await write(path.join(repo, "config", "local.json"), "new");
    await write(path.join(repo, "config", "env", "dev"), "dev");
    await symlink("local.json", path.join(repo, "config", "current"));
    await write(path.join(worktree, "config", "local.json"), "old", 0o444);
    await write(path.join(worktree, "config", "env", "own"), "own");
    await symlink("env/own", path.join(worktree, "config", "current"));

    await Effect.runPromise(copy("config"));

    const read = (name: string) => readFile(path.join(worktree, "config", name), "utf8");
    expect(await read("local.json")).toBe("new");
    expect(await read("env/dev")).toBe("dev");
    expect(await read("env/own")).toBe("own");
    expect(await readlink(path.join(worktree, "config", "current"))).toBe("local.json");
  });

  test("fails with the path when the worktree has a file in the place of a folder", async () => {
    await write(path.join(repo, "deps", "lib", "a.js"), "a");
    await write(path.join(worktree, "deps", "lib"), "file");

    const failure = await Effect.runPromise(Effect.flip(copy("deps")));

    expect(failure.message).toContain(path.join(worktree, "deps", "lib"));
    expect(await readFile(path.join(worktree, "deps", "lib"), "utf8")).toBe("file");
  });

  test.skipIf(isWindows || process.getuid?.() === 0)(
    "names a file that it cannot read",
    async () => {
      const secret = path.join(repo, "deps", "lib", "secret");
      await write(secret, "secret", 0o000);

      const failure = await Effect.runPromise(Effect.flip(copy("deps")));

      expect(failure).toMatchObject({ operation: "worktreeFile.copyDirectory" });
      expect(failure.message).toContain(secret);
    },
  );

  test("copies the files of three folders at once", async () => {
    for (const name of ["a", "b", "c", "d", "e"])
      await write(path.join(repo, "deps", name, "file"), name);
    const { promise: threeStarted, resolve: startThree } = Promise.withResolvers<void>();
    let active = 0;
    let mostActive = 0;
    const originalCopyFile = fsp.copyFile;
    const copyFile = spyOn(fsp, "copyFile").mockImplementation(async (...input) => {
      active += 1;
      mostActive = Math.max(mostActive, active);
      if (active === 3) startThree();
      await threeStarted;
      await originalCopyFile(...input);
      active -= 1;
    });
    try {
      await Effect.runPromise(copy("deps"));

      expect(copyFile).toHaveBeenCalledTimes(5);
      expect(mostActive).toBe(3);
    } finally {
      copyFile.mockRestore();
    }
  });

  test("reads the canonical path of the links only", async () => {
    for (const name of ["a", "b", "c", "d", "e"])
      await write(path.join(repo, "deps", name, "file"), name);
    await symlink("a/file", path.join(repo, "deps", "current"));
    const realpathSpy = spyOn(fsp, "realpath");
    try {
      await Effect.runPromise(copy("deps"));

      const inside = realpathSpy.mock.calls
        .map(([input]) => String(input))
        .filter((input) => input.startsWith(path.join(repo, "deps") + path.sep));
      expect(inside).toEqual([path.join(repo, "deps", "current")]);
    } finally {
      realpathSpy.mockRestore();
    }
  });

  test("starts no file after an interruption", async () => {
    for (let index = 0; index < 20; index += 1)
      await write(path.join(repo, "deps", `file-${index}`), "content");
    const { promise: firstStarted, resolve: startFirst } = Promise.withResolvers<void>();
    const { promise: interrupted, resolve: finishInterruption } = Promise.withResolvers<void>();
    const originalCopyFile = fsp.copyFile;
    const copyFile = spyOn(fsp, "copyFile").mockImplementation(async (...input) => {
      startFirst();
      await interrupted;
      await originalCopyFile(...input);
    });
    try {
      const fiber = Effect.runFork(copy("deps"));
      await firstStarted;
      await Effect.runPromise(Fiber.interrupt(fiber));
      finishInterruption();
      await copyFile.mock.results[0]?.value;
      // The copy of the first file still sets its times.
      await Bun.sleep(50);

      expect(copyFile).toHaveBeenCalledTimes(1);
    } finally {
      copyFile.mockRestore();
    }
  });
});
