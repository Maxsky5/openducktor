import type { FileStatus, GitFileDiff } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  HostResourceError,
  HostValidationError,
  type HostValidationErrorAggregate,
} from "../../effect/host-errors";
import {
  combineOutput,
  type GitCommandRunner,
  requireNonEmptyEffect,
  runGit,
  runGitAllowFailure,
} from "./git-command-runner";
import { DIFF_PREFIX_OPTIONS } from "./git-diff-header";
import {
  createDiffReader,
  patchBudget,
  type PatchBudget,
  readDiffSections,
} from "./git-patch-stream";
import type { UntrackedFile } from "./git-untracked-batch";
import {
  expandUntrackedStatusPaths,
  type GitDiffError,
  loadUntrackedDiffs,
} from "./git-untracked-diff";

const gitOperationError = (message: string, operation: string): HostOperationError =>
  new HostOperationError({ message, operation });
const gitResourceError = (
  message: string,
  operation: string,
  resource: string,
): HostResourceError => new HostResourceError({ message, operation, resource });
const gitValidationError = (message: string, field: string): HostValidationError =>
  new HostValidationError({ message, field });
const emptyTreeSha1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const emptyTreeSha256 = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";
type DiffStats = { additions: number; deletions: number };

/**
 * Reads `git diff --numstat -z`, which writes each path without quotes. A record is
 * `<added>\t<deleted>\t<path>\0`. A rename or a copy has an empty path, then
 * `<old path>\0<new path>\0`. A binary file counts `-` lines.
 */
const parseNumstat = (output: string): Map<string, DiffStats> => {
  const stats = new Map<string, DiffStats>();
  const fields = output.split("\0");
  for (let index = 0; index < fields.length; index += 1) {
    const record = /^(\d+|-)\t(\d+|-)\t(.*)$/su.exec(fields[index] ?? "");
    if (!record) continue;
    let file = record[3] ?? "";
    if (file === "") {
      file = fields[index + 2] ?? "";
      index += 2;
    }
    stats.set(file, {
      additions: Number.parseInt(record[1] ?? "", 10) || 0,
      deletions: Number.parseInt(record[2] ?? "", 10) || 0,
    });
  }
  return stats;
};

const readSections = (text: string, budget: PatchBudget) => {
  const reader = createDiffReader(budget);
  reader.write(Buffer.from(text));
  return reader.finish();
};

export const buildFileDiffs = (
  runner: GitCommandRunner,
  workingDirectory: string,
  fileStatuses: FileStatus[],
  numstatOutput: string,
  diffOutput: string | GitFileDiff[],
  /** Full object IDs let a content hash detect binary and untracked changes. */
  options: {
    fullIndex?: boolean;
    budget?: PatchBudget;
    include?: ((file: string) => boolean) | undefined;
  } = {},
): Effect.Effect<GitFileDiff[], GitDiffError> =>
  Effect.gen(function* () {
    const stats = parseNumstat(numstatOutput);
    const budget = options.budget ?? patchBudget();
    const results = Array.isArray(diffOutput) ? diffOutput : readSections(diffOutput, budget);
    for (const entry of results) {
      const counts = stats.get(entry.file);
      if (counts) Object.assign(entry, counts);
    }
    const filesWithDiffs = new Set(results.map((entry) => entry.file));
    for (const [file, fileStats] of stats) {
      if (!filesWithDiffs.has(file) && (!options.include || options.include(file))) {
        results.push({
          file,
          type: "modified",
          additions: fileStats.additions,
          deletions: fileStats.deletions,
          diff: "",
        });
        filesWithDiffs.add(file);
      }
    }
    const untrackedFiles = new Map<string, UntrackedFile>();
    const statusPaths = new Set(
      fileStatuses.filter((status) => status.status === "untracked").map((status) => status.path),
    );
    for (const statusPath of statusPaths) {
      for (const file of yield* expandUntrackedStatusPaths(runner, workingDirectory, statusPath)) {
        if (filesWithDiffs.has(file.path) || untrackedFiles.has(file.path)) {
          continue;
        }
        untrackedFiles.set(file.path, file);
      }
    }
    const untracked = yield* loadUntrackedDiffs(
      runner,
      workingDirectory,
      untrackedFiles,
      options.fullIndex === true,
      budget,
    );
    for (const entry of untracked) results.push(entry);
    results.sort((left, right) => left.file.localeCompare(right.file));
    return results;
  });

export const loadDiffPayload = (
  runner: GitCommandRunner,
  workingDirectory: string,
  targetBranch?: string,
): Effect.Effect<
  {
    numstat: string;
    diff: GitFileDiff[];
    budget: PatchBudget;
  },
  GitDiffError
> =>
  Effect.gen(function* () {
    const target = targetBranch?.trim() || "HEAD";
    const numstatResult = yield* runner(
      workingDirectory,
      ["diff", "--numstat", "-z", "--end-of-options", target],
      { allowFailure: true, records: true },
    );
    if (!numstatResult.ok) {
      return yield* Effect.fail(
        gitOperationError(
          `git diff --numstat ${target} failed: ${combineOutput(numstatResult.stdout, numstatResult.stderr)}`,
          "git.diff.numstat",
        ),
      );
    }
    const budget = patchBudget();
    const diff = yield* readDiffSections(
      runner,
      workingDirectory,
      ["diff", ...DIFF_PREFIX_OPTIONS, "--end-of-options", target],
      budget,
    );
    return { numstat: numstatResult.stdout, diff, budget };
  });

const emptyTreeOid = (
  runner: GitCommandRunner,
  workingDirectory: string,
): Effect.Effect<string, HostOperationErrorAggregate | HostValidationErrorAggregate> =>
  Effect.gen(function* () {
    const objectFormat = (yield* runGit(runner, workingDirectory, [
      "rev-parse",
      "--show-object-format",
    ])).trim();
    if (objectFormat === "sha1") {
      return emptyTreeSha1;
    }
    if (objectFormat === "sha256") {
      return emptyTreeSha256;
    }
    return yield* Effect.fail(
      gitValidationError(
        `Unsupported git object format for empty tree branch diff base: ${objectFormat}`,
        "objectFormat",
      ),
    );
  });
export const resolveBranchDiffBase = (
  runner: GitCommandRunner,
  workingDirectory: string,
  targetBranch: string,
): Effect.Effect<string, GitDiffError> =>
  Effect.gen(function* () {
    const target = yield* requireNonEmptyEffect(targetBranch, "target branch");
    const result = yield* runGitAllowFailure(runner, workingDirectory, [
      "merge-base",
      "--end-of-options",
      target,
      "HEAD",
    ]);
    if (!result.ok) {
      if (!result.stdout.trim() && !result.stderr.trim()) {
        return yield* emptyTreeOid(runner, workingDirectory);
      }
      return yield* Effect.fail(
        gitOperationError(
          `git merge-base ${target} HEAD failed for target branch '${target}': ${combineOutput(result.stdout, result.stderr)}`,
          "git.merge-base",
        ),
      );
    }
    const mergeBase = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (!mergeBase) {
      return yield* Effect.fail(
        gitResourceError(
          `git merge-base ${target} HEAD returned no merge base`,
          "git.merge-base",
          target,
        ),
      );
    }
    return mergeBase;
  });
export const loadBranchChangesDiffPayload = (
  runner: GitCommandRunner,
  workingDirectory: string,
  targetBranch: string,
): Effect.Effect<
  {
    numstat: string;
    diff: GitFileDiff[];
    budget: PatchBudget;
  },
  GitDiffError
> =>
  Effect.gen(function* () {
    const diffBase = yield* resolveBranchDiffBase(runner, workingDirectory, targetBranch);
    return yield* loadDiffPayload(runner, workingDirectory, diffBase);
  });
