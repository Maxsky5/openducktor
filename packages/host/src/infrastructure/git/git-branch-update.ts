import { lstat } from "node:fs/promises";
import path from "node:path";
import { Effect } from "effect";
import { HostOperationError, toHostOperationError } from "../../effect/host-errors";
import type {
  GitBranchUpdatePort,
  GitOperationInProgress,
} from "../../ports/git-branch-update-port";
import { combineOutput, type GitCommandRunner, pathExists, runGit } from "./git-command-runner";
import { readNoPromptEnvironment } from "./git-remote-fetch";
import { runGitRecords } from "./git-stream";
import { missingPath } from "./git-untracked-diff";
import {
  commitsAgainstTargetOrDefault,
  resolveUpstreamTargetConfigForBranch,
} from "./git-upstream";

/** The Git methods of an update that moves a branch forward in its checkout. */
export const createGitBranchUpdateMethods = (
  runner: GitCommandRunner,
  readEnv: () => NodeJS.ProcessEnv,
): Omit<GitBranchUpdatePort, "getTrackingBranch"> => ({
  readBranchUpstream: (repoPath, branch) =>
    resolveUpstreamTargetConfigForBranch(runner, repoPath, branch).pipe(
      Effect.map((upstream) => upstream ?? null),
    ),
  compareCommits: (repoPath, commitOid, baseOid) =>
    commitsAgainstTargetOrDefault(runner, repoPath, baseOid, commitOid),
  readOperationInProgress: (repoPath) => readOperationInProgress(runner, repoPath),
  hasChangedSubmodule: (repoPath) =>
    runGitRecords(runner, repoPath, ["diff-files", "-z"]).pipe(
      Effect.map((output) => SUBMODULE_RECORD.test(output)),
    ),
  findIgnoredPathInUpdate: (repoPath, fromOid, toOid) =>
    findIgnoredPathInUpdate(runner, repoPath, fromOid, toOid),
  fastForwardUnattended: (repoPath, commitOid) =>
    fastForwardUnattended(runner, readEnv(), repoPath, commitOid),
});

/** A record of `git diff-files` whose index entry is a submodule. */
const SUBMODULE_RECORD = /(?:^|\0):160000 /u;

/** The entries of the Git directory that exist while an operation runs, as `git status` reads them. */
const OPERATION_ENTRIES: readonly (readonly [string, GitOperationInProgress])[] = [
  ["MERGE_HEAD", "merge"],
  ["rebase-merge", "rebase"],
  // `git am` keeps its state in the same folder as a rebase, with this file in it.
  ["rebase-apply/applying", "patch series"],
  ["rebase-apply", "rebase"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["BISECT_LOG", "bisect"],
  // A cherry-pick or a revert of several commits keeps its state here between two commits.
  ["sequencer/todo", "cherry-pick or revert"],
];

const readOperationInProgress = (runner: GitCommandRunner, repoPath: string) =>
  Effect.gen(function* () {
    const output = yield* runGit(runner, repoPath, [
      "rev-parse",
      "--path-format=absolute",
      ...OPERATION_ENTRIES.flatMap(([entry]) => ["--git-path", entry]),
    ]);
    const paths = output.split(/\r?\n/u);
    for (const [index, [entry, operation]] of OPERATION_ENTRIES.entries()) {
      const entryPath = paths[index];
      if (!entryPath)
        return yield* new HostOperationError({
          operation: "git.rev-parse.git-path",
          message: `git rev-parse --git-path ${entry} returned no path`,
          details: { repoPath },
        });
      if (yield* pathExists(entryPath)) return operation;
    }
    return null;
  });

/** Git checks this many paths in one process, so the command line stays short. */
const IGNORED_PATH_BATCH = 100;

/**
 * Git lists the paths that the new commit adds. Only the few that the folder already holds need the
 * ignore rules, which also tell a changed letter case of a tracked file from an ignored file.
 */
const findIgnoredPathInUpdate = (
  runner: GitCommandRunner,
  repoPath: string,
  fromOid: string | null,
  toOid: string,
) =>
  Effect.gen(function* () {
    const args =
      fromOid === null
        ? ["ls-tree", "-r", "--name-only", "-z", toOid]
        : ["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", fromOid, toOid];
    const added = (yield* runGitRecords(runner, repoPath, args))
      .split("\0")
      .filter((entry) => entry.length > 0);
    const occupied = yield* Effect.tryPromise({
      try: () => occupiedPaths(repoPath, added),
      catch: (cause) => toHostOperationError(cause, "git.findIgnoredPathInUpdate", { repoPath }),
    });
    for (let start = 0; start < occupied.length; start += IGNORED_PATH_BATCH) {
      const ignored = yield* runGitRecords(runner, repoPath, [
        "--literal-pathspecs",
        "ls-files",
        "--others",
        "--ignored",
        "--exclude-standard",
        "-z",
        "--",
        ...occupied.slice(start, start + IGNORED_PATH_BATCH),
      ]);
      const [first] = ignored.split("\0");
      if (first) return first;
    }
    return null;
  });

type PathKind = "missing" | "folder" | "file";

/** The paths that exist at an added path, or the file that stands where its folder must go. */
const occupiedPaths = async (root: string, added: readonly string[]): Promise<string[]> => {
  const kinds = new Map<string, PathKind>();
  const kindOf = async (relativePath: string) => {
    const known = kinds.get(relativePath);
    if (known) return known;
    const stats = await lstat(path.join(root, relativePath)).catch(missingPath);
    const existing = stats?.isDirectory() ? "folder" : "file";
    const kind: PathKind = stats === null ? "missing" : existing;
    kinds.set(relativePath, kind);
    return kind;
  };
  const occupied = new Set<string>();
  for (const entry of added) {
    let current = entry;
    let kind = await kindOf(current);
    while (kind === "missing" && current.includes("/")) {
      current = current.slice(0, current.lastIndexOf("/"));
      kind = await kindOf(current);
    }
    if (kind === "file" || (kind === "folder" && current === entry)) occupied.add(current);
  }
  return [...occupied];
};

/**
 * Git must not stash, and must not overwrite an ignored file, which it does by default. It must also
 * move the branch when `branch.<name>.mergeOptions` asks for a squash, which only stages the changes.
 * Filters and hooks get closed input and no credential prompt, because nobody watches this command.
 */
const fastForwardUnattended = (
  runner: GitCommandRunner,
  env: NodeJS.ProcessEnv,
  repoPath: string,
  commitOid: string,
) =>
  Effect.gen(function* () {
    const result = yield* runner(
      repoPath,
      ["merge", "--ff-only", "--no-squash", "--no-autostash", "--no-overwrite-ignore", commitOid],
      {
        allowFailure: true,
        stdin: "",
        env: yield* readNoPromptEnvironment(runner, env, repoPath),
      },
    );
    if (!result.ok)
      return yield* new HostOperationError({
        operation: "git.merge",
        message: `git merge --ff-only failed: ${combineOutput(result.stdout, result.stderr)}`,
        details: { repoPath, commitOid },
      });
  });
