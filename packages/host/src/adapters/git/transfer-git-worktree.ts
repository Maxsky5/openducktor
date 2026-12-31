import type { Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import type { TransferGit } from "@openducktor/contracts/runner-link";
import { git, names, run } from "./transfer-git-command";

export const statIfPresent = async (file: string): Promise<Stats | null> =>
  lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });

export function parentPaths(file: string): string[] {
  const parents: string[] = [];
  for (let i = file.indexOf("/"); i !== -1; i = file.indexOf("/", i + 1))
    parents.push(file.slice(0, i));
  return parents;
}

export async function fileAt(root: string, file: string): Promise<string> {
  const segments = file.split("/");
  if (
    segments.some(
      (s) =>
        !s || s === "." || s === ".." || /^(?:\.git|git~1)[ .]*$/i.test(s) || /[\\:\0]/.test(s),
    )
  )
    throw new Error(`Unsafe Git path: ${file}`);
  for (const parent of parentPaths(file)) {
    const entry = await statIfPresent(path.join(root, parent));
    if (entry && !entry.isDirectory()) throw new Error(`Unsafe parent of ${file}`);
  }
  return path.join(root, file);
}

export async function inspect(
  dir: string,
  branchName?: string | null,
): Promise<Pick<TransferGit, "head" | "attached" | "branch">> {
  if ((await realpath(dir)) !== (await realpath(await run(dir, ["rev-parse", "--show-toplevel"]))))
    throw new Error("Select the root of the registered worktree.");
  const gitDir = await run(dir, ["rev-parse", "--absolute-git-dir"]);
  for (const op of [
    "rebase-apply",
    "rebase-merge",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_LOG",
    "sequencer",
    "index.lock",
  ])
    if (await statIfPresent(path.join(gitDir, op)))
      throw new Error(`Finish or abort ${op} in ${dir} before moving.`);
  const head = await run(dir, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const current = await run(dir, ["branch", "--show-current"]);
  const name = current || branchName;
  const branch = name
    ? { name, tip: await run(dir, ["rev-parse", "--verify", `refs/heads/${name}^{commit}`]) }
    : null;
  return { head, attached: Boolean(current), branch };
}

export async function diffPaths(dir: string, args: string[]): Promise<string[]> {
  const fields = names(
    await git(dir, [...args, "--raw", "--no-renames", "--ignore-submodules=none", "-z"]),
  );
  const files: string[] = [];
  const submodules: string[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const [before, after] = fields[i]!.split(" ");
    const file = fields[i + 1]!;
    if (before === ":160000" || after === "160000") submodules.push(file);
    else files.push(file);
  }
  if (submodules.length)
    throw new Error(`Resolve changes to submodules before moving: ${submodules.join(", ")}`);
  return files;
}

export const changedTreePaths = (dir: string, from: string, to: string): Promise<string[]> =>
  diffPaths(dir, ["diff-tree", "-r", from, to]);
