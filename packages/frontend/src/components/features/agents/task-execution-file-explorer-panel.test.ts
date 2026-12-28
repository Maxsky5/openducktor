import { describe, expect, test } from "bun:test";
import type { WorkspaceFileTreeEntry } from "@openducktor/contracts";
import {
  buildTaskExecutionFileTreeGitStatusEntries,
  buildTaskExecutionFileTreeInputPaths,
} from "./task-execution-file-explorer-model";

const fileEntry = (
  path: string,
  gitStatus: WorkspaceFileTreeEntry["gitStatus"] = null,
): WorkspaceFileTreeEntry => ({
  kind: "file",
  path,
  size: 24,
  mtimeMs: 1_760_000_000_000,
  gitStatus,
});

const directoryEntry = (path: string): WorkspaceFileTreeEntry => ({
  kind: "directory",
  path,
  size: null,
  mtimeMs: null,
  gitStatus: null,
});

describe("buildTaskExecutionFileTreeInputPaths", () => {
  test("passes explicit directories and file leaves to PierreTrees", () => {
    expect(
      buildTaskExecutionFileTreeInputPaths([
        directoryEntry(".agent"),
        directoryEntry(".agent/.shared"),
        fileEntry(".agent/.shared/charts.csv"),
      ]),
    ).toEqual([".agent/", ".agent/.shared/", ".agent/.shared/charts.csv"]);
  });
});

describe("buildTaskExecutionFileTreeGitStatusEntries", () => {
  test("passes directory-only statuses with PierreTrees directory syntax", () => {
    const directory = directoryEntry("nested-checkout");
    directory.gitStatus = "untracked";

    expect(buildTaskExecutionFileTreeGitStatusEntries([directory])).toEqual([
      { path: "nested-checkout/", status: "untracked" },
    ]);
  });

  test("passes changed file statuses to PierreTrees", () => {
    expect(
      buildTaskExecutionFileTreeGitStatusEntries([
        directoryEntry("packages"),
        directoryEntry("packages/frontend"),
        fileEntry("packages/frontend/src/App.tsx", "modified"),
      ]),
    ).toEqual([{ path: "packages/frontend/src/App.tsx", status: "modified" }]);
  });
});
