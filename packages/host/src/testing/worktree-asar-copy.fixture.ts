import path from "node:path";
import { Effect } from "effect";
import { createWorktreeFileAdapter } from "../adapters/filesystem/worktree-file-adapter";

// The test creates and compares the files, because Electron changes the file functions here.
const [directory = ""] = process.argv.slice(2);
const files = createWorktreeFileAdapter();
await Effect.runPromise(
  files.copyConfiguredPaths(path.join(directory, "repo"), path.join(directory, "worktree"), [
    "deps",
    "app.asar",
  ]),
);
await Effect.runPromise(files.removePathIfPresent(path.join(directory, "repo")));
