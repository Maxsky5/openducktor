import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import {
  readDataFolderInRepository,
  requireOutsideSessionFolders,
} from "../../ports/session-folders-port";
import { createMachinePaths } from "./machine-paths-adapter";
import { createSessionFoldersAdapter } from "./session-folders-adapter";
import { createWorktreeFileAdapter } from "./worktree-file-adapter";

let root: string;
let dataFolder: string;
const released: string[] = [];
const run = Effect.runPromise;

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-session-folders-")));
  dataFolder = path.join(root, "data");
  await mkdir(dataFolder);
  released.length = 0;
});
afterEach(() => rm(root, { recursive: true, force: true }));

const createFolders = () =>
  createSessionFoldersAdapter({
    paths: createMachinePaths(dataFolder),
    releaseDirectory: (directory) => Effect.sync(() => void released.push(directory)),
    removeDirectory: createWorktreeFileAdapter().removePathIfPresent,
  });

describe("session folders", () => {
  test("creates one empty folder for each name, also at the same time", async () => {
    const folders = createFolders();
    const results = await Promise.allSettled([
      run(folders.create({ folderName: "one" })),
      run(folders.create({ folderName: "one" })),
      run(folders.create({ folderName: "two" })),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(2);
    expect((await run(folders.listFolders())).sort()).toEqual([
      path.join(dataFolder, "session-folders", "one"),
      path.join(dataFolder, "session-folders", "two"),
    ]);
  });

  test.each([".git folder", ".git file"])(
    "refuses a data folder below a %s and creates nothing",
    async (kind) => {
      if (kind === ".git folder") await mkdir(path.join(root, ".git"));
      else await writeFile(path.join(root, ".git"), "gitdir: elsewhere");
      const folders = createFolders();
      for (const work of [
        folders.create({ folderName: "one" }),
        folders.recreate({ workingDirectory: path.join(dataFolder, "session-folders", "one") }),
      ]) {
        const failure = await run(Effect.flip(work));
        expect(readDataFolderInRepository(failure)).toEqual({ dataFolder, repositoryPath: root });
        expect(failure.message).toContain("Move the OpenDucktor data folder");
      }
      expect(existsSync(path.join(dataFolder, "session-folders"))).toBe(false);
    },
  );

  test("keeps an existing folder in a repository, because only a new folder needs the check", async () => {
    const folders = createFolders();
    const workingDirectory = await run(folders.create({ folderName: "one" }));
    await writeFile(path.join(workingDirectory, "kept.txt"), "x");
    await mkdir(path.join(root, ".git"));
    expect(await run(folders.recreate({ workingDirectory }))).toBe(workingDirectory);
    expect(existsSync(path.join(workingDirectory, "kept.txt"))).toBe(true);
  });

  test("refuses a repository in the session folders, also through a link", async () => {
    const folders = createFolders();
    const folder = await run(folders.create({ folderName: "one" }));
    await symlink(folder, path.join(root, "link"));
    for (const directory of [
      folder,
      path.join(folder, "nested", "repo"),
      path.join(root, "link", "repo"),
      path.join(dataFolder, "session-folders"),
    ])
      await expect(run(requireOutsideSessionFolders(folders, directory))).rejects.toThrow(
        "in the session folders of OpenDucktor",
      );
    for (const directory of [root, dataFolder, path.join(dataFolder, "session-folders-old")])
      await run(requireOutsideSessionFolders(folders, directory));
  });

  test("discards only an empty folder", async () => {
    const folders = createFolders();
    const workingDirectory = await run(folders.create({ folderName: "one" }));
    await writeFile(path.join(workingDirectory, "a.txt"), "x");
    expect(await run(folders.discardEmpty({ workingDirectory }))).toEqual({ removed: false });
    await rm(path.join(workingDirectory, "a.txt"));
    expect(await run(folders.discardEmpty({ workingDirectory }))).toEqual({ removed: true });
    expect(released).toEqual([workingDirectory]);
    expect(await run(folders.discardEmpty({ workingDirectory }))).toEqual({ removed: true });
  });

  test("names a missing folder, and creates it again at the same path", async () => {
    const folders = createFolders();
    const workingDirectory = await run(folders.create({ folderName: "one" }));
    await writeFile(path.join(workingDirectory, "a.txt"), "x");
    await run(folders.remove({ workingDirectory }));
    await run(folders.remove({ workingDirectory }));
    await expect(run(folders.requireFolder(workingDirectory))).rejects.toThrow(workingDirectory);
    expect(await run(folders.recreate({ workingDirectory }))).toBe(workingDirectory);
    expect(await run(folders.listEntries(workingDirectory))).toEqual([]);
  });

  test("touches only a direct child of its root", async () => {
    const folders = createFolders();
    const workingDirectory = await run(folders.create({ folderName: "one" }));
    await mkdir(path.join(workingDirectory, "nested"));
    const outside = path.join(root, "outside");
    await mkdir(outside);
    const link = path.join(dataFolder, "session-folders", "link");
    await symlink(outside, link);
    for (const target of [
      outside,
      dataFolder,
      path.join(dataFolder, "session-folders"),
      path.join(workingDirectory, "nested"),
      path.join(workingDirectory, "..", "..", "..", "outside"),
      link,
    ]) {
      await expect(run(folders.remove({ workingDirectory: target }))).rejects.toThrow();
      await expect(run(folders.requireFolder(target))).rejects.toThrow();
    }
    expect(existsSync(outside)).toBe(true);
    expect(existsSync(path.join(workingDirectory, "nested"))).toBe(true);
  });

  test("lists files without the content of .git and node_modules, and follows no link", async () => {
    const folders = createFolders();
    const workingDirectory = await run(folders.create({ folderName: "one" }));
    for (const folder of [".git/objects", "app/node_modules/pkg", "app/src"])
      await mkdir(path.join(workingDirectory, folder), { recursive: true });
    await writeFile(path.join(workingDirectory, "app/src/main.ts"), "x");
    await writeFile(path.join(workingDirectory, "app/node_modules/pkg/index.js"), "x");
    await symlink(root, path.join(workingDirectory, "link"));
    const entries = await run(folders.listEntries(workingDirectory));
    expect(entries.sort((left, right) => left.path.localeCompare(right.path))).toEqual([
      { path: ".git", kind: "directory" },
      { path: "app", kind: "directory" },
      { path: "app/node_modules", kind: "directory" },
      { path: "app/src", kind: "directory" },
      { path: "app/src/main.ts", kind: "file" },
      { path: "link", kind: "file" },
    ]);
  });
});
