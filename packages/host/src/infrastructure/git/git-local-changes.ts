import type { GitCommitAllResult, GitCurrentBranch } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { GitFileStatus, GitLocalChangesData, GitPortError } from "../../ports/git-port";
import {
  combineOutput,
  type GitCommandRunner,
  requireNonEmptyEffect,
  runGit,
  runGitAllowFailure,
} from "./git-command-runner";
import { runGitRecords } from "./git-stream";
import { buildFileDiffs } from "./git-diff";
import { patchBudget, readDiffSections } from "./git-patch-stream";
import { DIFF_PREFIX_OPTIONS } from "./git-diff-header";
import {
  isUnmergedStatusPair,
  type PorcelainEntry,
  parsePorcelainEntries,
  porcelainCharToStatus,
  requireNoUnmergedPaths,
  statusFromEntry,
} from "./git-status";
import {
  loadRebaseConflictContext,
  resolveTrackedUpstreamReference,
  resolveUpstreamAheadBehind,
} from "./git-upstream";

type LocalChangeReads = {
  branch: () => Effect.Effect<GitCurrentBranch, GitPortError>;
  statusOutput: () => Effect.Effect<string, GitPortError>;
};

/** A write fails with this text when the reviewed content differs from Git now. */
export const STALE_SELECTION_MESSAGE =
  "The displayed changes are out of date. Refresh and review them.";

export const invalid = (message: string, field?: string): HostValidationError =>
  new HostValidationError(field === undefined ? { message } : { message, field });

/**
 * Options for every local diff read. Text conversion and external diff drivers change hunks for
 * human review, so a chunk shown with them can differ from the patch that Git applies. A
 * `diff.submodule` setting can replace the submodule entry. Display and write reads use the same
 * options, so a chunk index names the same hunk in both.
 */
export const RAW_DIFF_OPTIONS = [
  ...DIFF_PREFIX_OPTIONS,
  // The status read finds renames too, whatever `diff.renames` holds.
  "--find-renames",
  "--full-index",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--submodule=short",
];

/** A pathspec that matches one repository-relative path, with no wildcard. */
export const literal = (filePath: string): string => `:(top,literal)${filePath}`;

/** Reads both porcelain columns, so a partly staged path belongs to both groups. */
const classifyStatusEntries = (entries: PorcelainEntry[]) => {
  const unstaged: GitFileStatus[] = [];
  const staged: GitFileStatus[] = [];
  const conflicted: GitFileStatus[] = [];
  for (const entry of entries) {
    if (entry.index === "!") continue;
    if (isUnmergedStatusPair(entry.index, entry.worktree)) {
      conflicted.push({ path: entry.path, status: "unmerged", staged: false });
      continue;
    }
    if (entry.index === "?") {
      unstaged.push({ path: entry.path, status: "untracked", staged: false });
      continue;
    }
    if (entry.index !== " ") {
      const status: GitFileStatus = {
        path: entry.path,
        status: porcelainCharToStatus(entry.index),
        staged: true,
      };
      if (entry.originalPath && "RC".includes(entry.index)) {
        status.originalPath = entry.originalPath;
      }
      staged.push(status);
    }
    if (entry.worktree !== " ") {
      const status: GitFileStatus = {
        path: entry.path,
        status: porcelainCharToStatus(entry.worktree),
        staged: false,
      };
      // Git reports a worktree rename only for an intent-to-add destination.
      if (entry.originalPath && entry.worktree === "R") status.originalPath = entry.originalPath;
      unstaged.push(status);
    }
  }
  return { unstaged, staged, conflicted };
};

const loadGroupDiffs = (
  runner: GitCommandRunner,
  workingDirectory: string,
  fileStatuses: GitFileStatus[],
  diffArgs: string[],
  include?: (file: string) => boolean,
) =>
  Effect.gen(function* () {
    const args = ["diff", ...RAW_DIFF_OPTIONS, ...diffArgs];
    const budget = patchBudget();
    const [numstat, patch] = yield* Effect.all(
      [
        runGitRecords(runner, workingDirectory, [...args, "--numstat", "-z"]),
        readDiffSections(runner, workingDirectory, args, budget, include),
      ],
      { concurrency: "unbounded" },
    );
    return yield* buildFileDiffs(runner, workingDirectory, fileStatuses, numstat, patch, {
      fullIndex: true,
      budget,
      include,
    });
  });

export const loadLocalChanges = (
  runner: GitCommandRunner,
  workingDirectory: string,
  reads: LocalChangeReads,
): Effect.Effect<GitLocalChangesData, GitPortError> =>
  Effect.gen(function* () {
    // Reads run with optional locks off, so independent reads run at the same time.
    const [currentBranch, statusOutput] = yield* Effect.all(
      [reads.branch(), reads.statusOutput()],
      {
        concurrency: "unbounded",
      },
    );
    const entries = parsePorcelainEntries(statusOutput);
    const fileStatuses = entries.map(statusFromEntry);
    const groups = classifyStatusEntries(entries);
    // Passing every conflict as a pathspec can exceed the system argument limit. --ours
    // produces ordinary file sections instead of combined diffs. The conflict group uses
    // HEAD because the index can lack our side of a modify/delete conflict.
    const conflicts = new Set(groups.conflicted.map((status) => status.path));
    const excludeConflicts = conflicts.size ? (file: string) => !conflicts.has(file) : undefined;
    const [unstagedDiffs, stagedDiffs, conflictedDiffs, upstreamAheadBehind, gitConflict] =
      yield* Effect.all(
        [
          loadGroupDiffs(
            runner,
            workingDirectory,
            groups.unstaged,
            conflicts.size ? ["--ours", "--diff-filter=u"] : [],
            excludeConflicts,
          ),
          loadGroupDiffs(
            runner,
            workingDirectory,
            groups.staged,
            conflicts.size ? ["--cached", "--diff-filter=u"] : ["--cached"],
          ),
          conflicts.size > 0 && currentBranch.revision
            ? loadGroupDiffs(
                runner,
                workingDirectory,
                groups.conflicted,
                ["--no-renames", "HEAD"],
                (file) => conflicts.has(file),
              )
            : Effect.succeed([]),
          resolveTrackedUpstreamReference(runner, workingDirectory, currentBranch.name).pipe(
            Effect.flatMap((upstreamTarget) =>
              resolveUpstreamAheadBehind(
                runner,
                workingDirectory,
                upstreamTarget,
                currentBranch.revision,
              ),
            ),
          ),
          loadRebaseConflictContext(runner, workingDirectory, currentBranch, fileStatuses),
        ],
        { concurrency: "unbounded" },
      );
    const changes: GitLocalChangesData = {
      currentBranch,
      fileStatuses,
      unstaged: { fileStatuses: groups.unstaged, fileDiffs: unstagedDiffs },
      staged: { fileStatuses: groups.staged, fileDiffs: stagedDiffs },
      conflicted: { fileStatuses: groups.conflicted, fileDiffs: conflictedDiffs },
      upstreamAheadBehind,
    };
    return gitConflict ? { ...changes, gitConflict } : changes;
  });

export const commitStaged = (
  runner: GitCommandRunner,
  workingDirectory: string,
  message: string,
): Effect.Effect<GitCommitAllResult, GitPortError> =>
  Effect.gen(function* () {
    const commitMessage = yield* requireNonEmptyEffect(message, "commit message");
    yield* requireNoUnmergedPaths(runner, workingDirectory);
    const staged = yield* runGitAllowFailure(runner, workingDirectory, [
      "diff",
      "--cached",
      "--quiet",
    ]);
    if (staged.ok) {
      return { outcome: "no_changes", output: "No staged changes to commit" };
    }
    if (staged.exitCode !== 1) {
      return yield* Effect.fail(
        new HostOperationError({
          operation: "git.diff.cached",
          message: `git diff --cached failed: ${combineOutput(staged.stdout, staged.stderr)}`,
        }),
      );
    }
    const commit = yield* runGitAllowFailure(runner, workingDirectory, [
      "commit",
      "-m",
      commitMessage,
    ]);
    const output = combineOutput(commit.stdout, commit.stderr);
    if (!commit.ok) {
      return yield* Effect.fail(
        new HostOperationError({
          operation: "git.commit",
          message: `git commit failed: ${output}`,
        }),
      );
    }
    return {
      outcome: "committed",
      commitHash: (yield* runGit(runner, workingDirectory, ["rev-parse", "HEAD"])).trim(),
      output,
    };
  });
