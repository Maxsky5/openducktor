import { heapStats } from "bun:jsc";
import type { FileStatus, GitFileDiff } from "@openducktor/contracts";
import { Effect } from "effect";
import { createDefaultGitRunner } from "../infrastructure/git/git-command-runner";
import { buildFileDiffs } from "../infrastructure/git/git-diff";

/**
 * Prints how many bytes the results of an untracked read keep. A process of its own has no memory
 * from other tests. Arguments: `together` or `alone`, the repository, and the files.
 */
const [mode, root = "", ...files] = process.argv.slice(2);
const runner = createDefaultGitRunner(() => process.env, { command: "git" });
const statuses = files.map((file): FileStatus => ({
  path: file,
  status: "untracked",
  staged: false,
}));
const read = (selection: FileStatus[]) =>
  Effect.runPromise(buildFileDiffs(runner, root, selection, "", "", { fullIndex: true }));
const usedBytes = () => {
  Bun.gc(true);
  const { extraMemorySize, heapSize } = heapStats();
  return extraMemorySize + heapSize;
};

await read(statuses.slice(0, 1));
const before = usedBytes();
const results: GitFileDiff[] = [];
if (mode === "together") results.push(...(await read(statuses)));
else for (const status of statuses) results.push(...(await read([status])));
const kept = usedBytes() - before;
console.log(JSON.stringify({ kept, count: results.length }));
