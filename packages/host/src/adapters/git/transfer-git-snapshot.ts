import { createHash } from "node:crypto";
import { readdir, readFile, readlink, rm } from "node:fs/promises";
import path from "node:path";
import type { TransferGit } from "@openducktor/contracts/runner-link";
import { git, names, run } from "./transfer-git-command";
import {
  changedTreePaths,
  diffPaths,
  fileAt,
  inspect,
  parentPaths,
  statIfPresent,
} from "./transfer-git-worktree";

export const refs = (moveId: string): string => `refs/odt/snapshots/${moveId}`;
const temporaryIndexPath = async (dir: string, moveId: string): Promise<string> =>
  path.join(await run(dir, ["rev-parse", "--absolute-git-dir"]), `odt-${moveId}.index`);
const digest = (...values: string[]): string =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex");

async function checkSubmodule(dir: string, file: string): Promise<void> {
  const folder = await fileAt(dir, file);
  const stat = await statIfPresent(folder);
  if (!stat) return;
  if (!stat.isDirectory()) throw new Error("Check the submodule directory " + file);
  if (!(await statIfPresent(path.join(folder, ".git")))) {
    // Git ignores loose files inside an uninitialized submodule.
    if ((await readdir(folder)).length)
      throw new Error("Check local files in submodule " + file + " before moving.");
    return;
  }
  // The parent diff cannot see edits hidden by a submodule's own index.
  const entries = names(await git(folder, ["ls-files", "-v", "-z", "--recurse-submodules"]));
  const hidden = entries.filter((row) => row[0] !== "H").map((row) => file + "/" + row.slice(2));
  if (hidden.length)
    throw new Error(
      "Resolve conflicts and clear assume-unchanged or skip-worktree inside the submodule before moving: " +
        hidden.join(", "),
    );
}

type SourceIndex = {
  entriesByPath: Map<string, { tag: string; mode: string }>;
  skippedPaths: string[];
  indexInfo: string;
};

async function readIndex(dir: string): Promise<SourceIndex> {
  const skippedPaths: string[] = [];
  const entries = names(await git(dir, ["ls-files", "--stage", "-v", "-z"]));
  const entriesByPath: SourceIndex["entriesByPath"] = new Map();
  const unresolved = new Set<string>();
  const indexInfo: string[] = [];
  for (const row of entries) {
    const tag = row[0]!;
    const entry = row.slice(2);
    const tab = entry.indexOf("\t");
    const file = entry.slice(tab + 1);
    if (!entry.slice(0, tab).endsWith(" 0")) {
      unresolved.add(file);
      continue;
    }
    indexInfo.push(entry + "\0");
    const mode = entry.slice(0, entry.indexOf(" "));
    entriesByPath.set(file, { tag, mode });
    const submodule = mode === "160000";
    // diff-files can omit assume-unchanged (h) and skip-worktree (S or s) paths.
    if (tag !== "H") {
      if (submodule)
        throw new Error(
          "Clear assume-unchanged and skip-worktree on submodule " + file + " before moving.",
        );
      skippedPaths.push(file);
    }
    if (submodule) await checkSubmodule(dir, file);
  }
  if (unresolved.size)
    throw new Error("Resolve index conflicts before moving: " + [...unresolved].join(", "));
  return { entriesByPath, skippedPaths, indexInfo: indexInfo.join("") };
}

async function writeStagedTree(dir: string, index: string, indexInfo: string): Promise<string> {
  await git(dir, ["read-tree", "--empty"], { index });
  await git(dir, ["update-index", "-z", "--index-info"], { index, input: indexInfo });
  const staged = await run(dir, ["write-tree"], { index });
  // --index-info cannot distinguish intent to add from a staged empty file.
  const mismatches = await diffPaths(dir, [
    "diff-index",
    "--cached",
    "--ita-invisible-in-index",
    "-r",
    staged,
  ]);
  if (mismatches.length)
    throw new Error(
      "The index changed or contains intent-to-add entries (git add -N). Stage or unstage these paths before moving: " +
        mismatches.join(", "),
    );
  return staged;
}

const gitFlagEnabled = async (dir: string, key: "core.filemode" | "core.symlinks") =>
  (await run(dir, ["config", "--type=bool", "--default", "true", "--get", key])) === "true";

async function writeWorkingTree(
  dir: string,
  index: string,
  files: ReadonlySet<string>,
  entriesByPath: SourceIndex["entriesByPath"],
  oidLength: number,
): Promise<string> {
  const trustMode = await gitFlagEnabled(dir, "core.filemode");
  let symlinks: boolean | undefined;
  const removals: string[] = [];
  const remove = (file: string) => removals.push(`0 ${"0".repeat(oidLength)}\t${file}\0`);
  const updates = new Map<string, string>();
  for (const file of [...files].sort()) {
    if (file.endsWith("/"))
      throw new Error("Move the nested repository out of " + file + " before moving.");
    // A replacement file hides the old directory's children. Never walk through it.
    if (parentPaths(file).some((parent) => updates.has(parent))) {
      remove(file);
      continue;
    }
    const target = await fileAt(dir, file);
    const entry = await statIfPresent(target);
    const indexed = entriesByPath.get(file);
    // An absent skip-worktree file is not a deletion in a sparse checkout.
    if (!entry && indexed?.tag.toUpperCase() === "S") continue;
    if (!entry || entry.isDirectory()) {
      remove(file);
      continue;
    }
    let mode: string;
    let input: Buffer;
    if (entry.isSymbolicLink()) {
      mode = "120000";
      input = await readlink(target, { encoding: "buffer" });
    } else if (entry.isFile()) {
      const indexedLink = indexed?.mode === "120000";
      if (indexedLink) symlinks ??= await gitFlagEnabled(dir, "core.symlinks");
      if (indexedLink && !symlinks) mode = "120000";
      else {
        const executable = trustMode ? entry.mode & 0o100 : indexed?.mode === "100755";
        mode = executable ? "100755" : "100644";
      }
      input = await readFile(target);
    } else {
      throw new Error("Unsupported file mode for " + file);
    }
    const oid = await run(dir, ["hash-object", "-w", "--no-filters", "--stdin"], { input });
    updates.set(file, `${mode} ${oid}\t${file}\0`);
  }
  if (removals.length || updates.size)
    await git(dir, ["update-index", "-z", "--index-info"], {
      index,
      input: [...removals, ...updates.values()].join(""),
    });
  return run(dir, ["write-tree"], { index });
}

type Snapshot = Omit<TransferGit, "indexCommit" | "worktreeCommit"> & {
  staged: string;
  working: string;
};

export async function snapshot(
  dir: string,
  moveId: string,
  branchName?: string | null,
): Promise<Snapshot> {
  const state = await inspect(dir, branchName);
  const index = await temporaryIndexPath(dir, moveId);
  const { entriesByPath, skippedPaths, indexInfo } = await readIndex(dir);
  const changed = await diffPaths(dir, ["-c", "status.showUntrackedFiles=all", "diff-files"]);
  const untracked = names(await git(dir, ["ls-files", "--others", "--exclude-standard", "-z"]));
  if (await statIfPresent(index)) throw new Error(`Temporary index already exists: ${index}`);
  try {
    const staged = await writeStagedTree(dir, index, indexInfo);
    const stagedPaths = (await changedTreePaths(dir, state.head, staged)).filter((file) =>
      entriesByPath.has(file),
    );
    const files = new Set([...stagedPaths, ...changed, ...skippedPaths, ...untracked]);
    const working = await writeWorkingTree(dir, index, files, entriesByPath, state.head.length);
    return {
      ...state,
      staged,
      working,
      fingerprint: digest(JSON.stringify(state), staged, working),
    };
  } finally {
    await rm(index, { force: true });
  }
}

export const pin = async (dir: string, moveId: string, state: TransferGit): Promise<void> => {
  const items = [
    `create ${refs(moveId)}/index ${state.indexCommit}`,
    `create ${refs(moveId)}/worktree ${state.worktreeCommit}`,
  ];
  if (state.branch) items.push(`create ${refs(moveId)}/branch ${state.branch.tip}`);
  await git(dir, ["update-ref", "--stdin"], { input: items.join("\n") + "\n" });
};

export async function capture(
  dir: string,
  moveId: string,
  branchName?: string | null,
): Promise<TransferGit> {
  const { staged, working, ...state } = await snapshot(dir, moveId, branchName);
  const commit = (tree: string, parents: string[]) =>
    run(dir, [
      "commit-tree",
      tree,
      ...parents.flatMap((p) => ["-p", p]),
      "-m",
      "OpenDucktor transfer",
    ]);
  const indexCommit = await commit(staged, [state.head]);
  const worktreeCommit = await commit(working, [state.head, indexCommit]);
  const result = { ...state, indexCommit, worktreeCommit };
  await pin(dir, moveId, result);
  return result;
}

export async function verify(dir: string, moveId: string, expected: TransferGit): Promise<void> {
  const current = await snapshot(dir, moveId, expected.branch?.name);
  if (current.fingerprint !== expected.fingerprint) {
    const files = new Set([
      ...(await changedTreePaths(dir, expected.indexCommit, current.staged)),
      ...(await changedTreePaths(dir, expected.worktreeCommit, current.working)),
    ]);
    throw new Error(
      `Source changed: ${[...files].join(", ") || "HEAD or branch"}. Review the changes and retry.`,
    );
  }
}
