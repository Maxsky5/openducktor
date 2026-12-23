import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LEFTOVER_FILE_COUNT_LIMIT } from "@openducktor/contracts";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { countLeftoverFiles } from "./worktree-leftover-files";

let root: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "odt-leftover-files-"));
  folder = join(root, "task-1");
  await mkdir(join(folder, "src", "empty"), { recursive: true });
});

afterEach(() => removeTestDirectory(root));

test("counts nested files, but not folders or the link of the removed worktree", async () => {
  await writeFile(join(folder, ".git"), `gitdir: ${join(root, "missing")}\n`);
  expect(await countLeftoverFiles(folder)).toBe(0);

  await writeFile(join(folder, "notes.txt"), "");
  await writeFile(join(folder, "src", "main.ts"), "");
  expect(await countLeftoverFiles(folder)).toBe(2);
});

test("does not follow a link to another folder", async () => {
  const outside = join(root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "one.txt"), "");
  await writeFile(join(outside, "two.txt"), "");
  await symlink(outside, join(folder, "link"), "junction");

  expect(await countLeftoverFiles(folder)).toBe(1);
});

test("stops at the limit", async () => {
  await Promise.all(
    Array.from({ length: LEFTOVER_FILE_COUNT_LIMIT + 5 }, (_, index) =>
      writeFile(join(folder, `${index}.txt`), ""),
    ),
  );

  expect(await countLeftoverFiles(folder)).toBe(LEFTOVER_FILE_COUNT_LIMIT);
});

test("returns null for a repository and for a worktree with its Git data", async () => {
  const gitData = join(root, "git-data");
  await mkdir(gitData);
  await writeFile(join(folder, ".git"), `gitdir: ${gitData}\n`);
  expect(await countLeftoverFiles(folder)).toBeNull();

  const repository = join(root, "repository");
  await mkdir(join(repository, ".git"), { recursive: true });
  expect(await countLeftoverFiles(repository)).toBeNull();
});
