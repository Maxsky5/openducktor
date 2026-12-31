import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import path from "node:path";
import type { TransferGit } from "@openducktor/contracts/runner-link";
import { git, names, run } from "./transfer-git-command";

type Pointer = { oid: string; size: number; files: Set<string> };

async function readPointers(repo: string, blobs: Map<string, Set<string>>) {
  const pointers = new Map<string, Pointer>();
  const ids = [...blobs.keys()];
  // Read only pointer-sized regular blobs. Batch by object ID so paths and binary data stay separate.
  for (let i = 0; i < ids.length; i += 4096) {
    const batch = ids.slice(i, i + 4096);
    const data = await git(repo, ["cat-file", "--batch"], { input: batch.join("\n") + "\n" });
    let offset = 0;
    for (const id of batch) {
      const end = data.indexOf(10, offset);
      const [oid, type, length] = data.toString("ascii", offset, end).split(" ");
      const size = Number(length);
      if (
        oid !== id ||
        type !== "blob" ||
        !Number.isInteger(size) ||
        size >= 1024 ||
        data[end + 1 + size] !== 10
      )
        throw new Error("Cannot verify Git blob for " + [...blobs.get(id)!].join(", "));
      const text = data.toString("utf8", end + 1, end + 1 + size);
      offset = end + size + 2;
      if (!/^version https:\/\/(?:git-lfs|hawser)\.github\.com\/spec\/v1\r?\n/.test(text)) continue;
      const hash = /^oid sha256:([a-f0-9]{64})\r?$/m.exec(text)?.[1];
      const bytes = Number(/^size (\d+)\r?$/m.exec(text)?.[1]);
      const files = blobs.get(id)!;
      if (!hash || !Number.isSafeInteger(bytes))
        throw new Error("Check the LFS pointer for " + [...files].join(", "));
      const pointer = pointers.get(hash);
      if (!pointer) pointers.set(hash, { oid: hash, size: bytes, files });
      else {
        if (pointer.size !== bytes)
          throw new Error("Conflicting LFS sizes for " + [...files].join(", "));
        for (const file of files) pointer.files.add(file);
      }
    }
  }
  return pointers;
}

async function checkLfs(repo: string, blobs: Map<string, Set<string>>) {
  const pointers = await readPointers(repo, blobs);
  if (!pointers.size) return;
  const common = await run(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const storage = await run(repo, ["config", "--path", "--default", "lfs", "--get", "lfs.storage"]);
  const missing = new Set<string>();
  for (const { oid, size, files } of pointers.values()) {
    const file = path.resolve(common, storage, "objects", oid.slice(0, 2), oid.slice(2, 4), oid);
    try {
      const stat = await lstat(file);
      if (stat.isFile() && stat.size === size) {
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(file)) hash.update(chunk);
        if (hash.digest("hex") === oid) continue;
      }
    } catch (cause) {
      if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT"))
        throw new Error("Check access to target LFS content for " + [...files].join(", "), {
          cause,
        });
    }
    for (const name of files) missing.add(name);
  }
  if (missing.size)
    throw new Error(
      "Restore the missing or corrupt LFS content on the target runner before moving: " +
        [...missing].join(", "),
    );
}

async function checkSubmodules(repo: string, head: string, links: Map<string, string>) {
  if (!links.size) return;
  let config: string[];
  try {
    config = names(
      await git(repo, ["config", "--null", "--blob", head + ":.gitmodules", "--list"]),
    );
  } catch (cause) {
    throw new Error("Check .gitmodules for " + [...links.keys()].join(", "), { cause });
  }
  const moduleNames = new Map<string, string>();
  for (const entry of config) {
    const match = /^submodule\.(.+)\.path\n([\s\S]+)$/.exec(entry);
    if (match) moduleNames.set(match[2]!, match[1]!);
  }
  for (const [file, oid] of links) {
    const name = moduleNames.get(file);
    if (!name || name.split(/[\\/]/).some((part) => !part || part === "." || part === ".."))
      throw new Error("Check the .gitmodules entry for " + file);
    const dir = await run(repo, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "modules/" + name,
    ]);
    try {
      if ((await run(repo, ["--git-dir=" + dir, "cat-file", "-t", oid])) !== "commit")
        throw new Error("The submodule reference is not a commit.");
    } catch (cause) {
      throw new Error(
        "Make submodule commit " + oid + " available on the target runner for " + file,
        { cause },
      );
    }
  }
}

export async function checkTransferContent(repo: string, state: TransferGit) {
  const blobs = new Map<string, Set<string>>();
  const versions = new Set([state.head, state.indexCommit, state.worktreeCommit]);
  if (state.branch) versions.add(state.branch.tip);
  for (const version of versions) {
    const links = new Map<string, string>();
    for (const entry of names(await git(repo, ["ls-tree", "-r", "-l", "-z", version]))) {
      const tab = entry.indexOf("\t");
      const [mode, , oid, size] = entry.slice(0, tab).split(/ +/);
      const file = entry.slice(tab + 1);
      if (mode === "160000") links.set(file, oid!);
      // A v1 pointer needs at least the version, SHA-256 object ID and size lines.
      if (!mode!.startsWith("100") || Number(size) < 120 || Number(size) >= 1024) continue;
      const files = blobs.get(oid!);
      if (files) files.add(file);
      else blobs.set(oid!, new Set([file]));
    }
    // Capture rejects changes to gitlinks, so only a detached branch tip can differ from HEAD.
    if (version === state.head || version === state.branch?.tip)
      await checkSubmodules(repo, version, links);
  }
  await checkLfs(repo, blobs);
}
