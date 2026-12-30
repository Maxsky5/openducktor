import { mkdir, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TransferGit } from "@openducktor/contracts/runner-link";
import { hasErrorCode } from "../filesystem/filesystem-error-code";
import { git, names } from "./transfer-git-command";
import {
  changedTreePaths,
  fileAt,
  inspect,
  parentPaths,
  statIfPresent,
} from "./transfer-git-worktree";

type TreeEntry = { mode: string; oid: string };

async function clearReplacedPaths(
  dir: string,
  files: ReadonlySet<string>,
  records: ReadonlyMap<string, TreeEntry>,
): Promise<void> {
  // Remove replaced files before inspecting their new children. Only remove empty
  // directories on the paths that must become files, starting with the deepest.
  const directories = new Set<string>();
  for (const file of [...files].sort()) {
    const target = await fileAt(dir, file);
    const old = await statIfPresent(target);
    if (old && !old.isDirectory()) await unlink(target);
    if (old?.isDirectory() && records.has(file)) directories.add(file);
    const parents = parentPaths(file);
    const start = parents.findIndex((parent) => directories.has(parent));
    if (start < 0) continue;
    for (const parent of parents.slice(start + 1)) directories.add(parent);
  }
  for (const folder of [...directories].reverse()) {
    const target = await fileAt(dir, folder);
    if (!(await statIfPresent(target))) continue;
    try {
      await rmdir(target);
    } catch (cause) {
      if (
        cause instanceof Error &&
        (hasErrorCode(cause, "ENOTEMPTY") || hasErrorCode(cause, "EEXIST"))
      )
        throw new Error(
          "Cannot replace nonempty directory " +
            folder +
            ". Check the target copy paths and setup actions.",
          { cause },
        );
      throw cause;
    }
  }
}

export async function restore(dir: string, state: TransferGit): Promise<void> {
  if ((await inspect(dir)).head !== state.head)
    throw new Error("Setup changed HEAD. Check the setup commands.");
  const files = new Set([
    ...(await changedTreePaths(dir, state.head, state.indexCommit)),
    ...(await changedTreePaths(dir, state.indexCommit, state.worktreeCommit)),
  ]);
  const tree = names(await git(dir, ["ls-tree", "-r", "-z", state.worktreeCommit]));
  const records = new Map<string, TreeEntry>();
  for (const row of tree) {
    const tab = row.indexOf("\t");
    const file = row.slice(tab + 1);
    if (!files.has(file)) continue;
    const [mode, , oid] = row.slice(0, tab).split(" ");
    records.set(file, { mode: mode!, oid: oid! });
  }
  await clearReplacedPaths(dir, files, records);
  for (const file of files) {
    const record = records.get(file);
    if (!record) continue;
    const target = await fileAt(dir, file);
    await mkdir(path.dirname(target), { recursive: true });
    const bytes = await git(dir, ["cat-file", "blob", record.oid]);
    if (record.mode === "120000") await symlink(bytes.toString(), target);
    else
      await writeFile(target, bytes, {
        flag: "wx",
        mode: record.mode === "100755" ? 0o755 : 0o644,
      });
  }
  await git(dir, ["read-tree", state.indexCommit]);
}
