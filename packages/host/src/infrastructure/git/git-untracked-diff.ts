import { lstat, stat } from "node:fs/promises";
import path from "node:path";
import type { GitFileDiff } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  HostResourceError,
  type HostResourceErrorAggregate,
  type HostValidationErrorAggregate,
  toHostOperationError,
} from "../../effect/host-errors";
import { combineOutput, type GitCommandRunner, runGitAllowFailure } from "./git-command-runner";
import { DIFF_PREFIX_OPTIONS } from "./git-diff-header";
import { loadUntrackedBatches, type UntrackedFile, untrackedDiffText } from "./git-untracked-batch";

export type GitDiffError =
  | HostOperationErrorAggregate
  | HostResourceErrorAggregate
  | HostValidationErrorAggregate;

/** Up to this count, a batch starts about as many processes as the single reads and saves no time. */
const SINGLE_READ_LIMIT = 10;
const SINGLE_READ_CONCURRENCY = 4;

const gitOperationError = (message: string, operation: string): HostOperationError =>
  new HostOperationError({ message, operation });
const gitResourceError = (
  message: string,
  operation: string,
  resource: string,
): HostResourceError => new HostResourceError({ message, operation, resource });

const loadNoIndexDiffPayload = (
  runner: GitCommandRunner,
  workingDirectory: string,
  filePath: string,
  fullIndex: boolean,
): Effect.Effect<GitFileDiff, GitDiffError> =>
  Effect.gen(function* () {
    const result = yield* runGitAllowFailure(runner, workingDirectory, [
      "diff",
      "--no-index",
      "--numstat",
      "-z",
      "--patch",
      ...DIFF_PREFIX_OPTIONS,
      ...(fullIndex ? ["--full-index"] : []),
      "--",
      "/dev/null",
      filePath,
    ]);
    if (!result.ok && result.exitCode !== 1) {
      const commandDescription = `git diff --no-index --numstat -z --patch -- /dev/null ${filePath}`;
      return yield* Effect.fail(
        gitOperationError(
          `${commandDescription} failed (exit ${result.exitCode ?? "unknown"}): ${combineOutput(result.stdout, result.stderr)}`,
          commandDescription,
        ),
      );
    }
    const output = result.stdout;
    // -z keeps paths verbatim. A two-path numstat record starts with an empty path.
    const header = /^(\d+|-)\t(\d+|-)\t([^\0]*)\0/.exec(output);
    let offset = header?.[0].length ?? 0;
    let file = header?.[3];
    if (file === "") {
      const oldPathEnd = output.indexOf("\0", offset);
      const newPathEnd = output.indexOf("\0", oldPathEnd + 1);
      if (output.slice(offset, oldPathEnd) === "/dev/null" && newPathEnd >= 0) {
        file = output.slice(oldPathEnd + 1, newPathEnd);
        offset = newPathEnd + 1;
      }
    }
    const patch = output.slice(offset + 1);
    if (
      !header ||
      file !== filePath ||
      output[offset] !== "\0" ||
      !patch.startsWith("diff --git ")
    ) {
      return yield* Effect.fail(
        gitResourceError(
          `git diff --no-index produced no matching diff entry for ${filePath}: ${combineOutput(output, result.stderr)}`,
          "git.diff.no-index",
          filePath,
        ),
      );
    }
    return {
      file: filePath,
      type: "added",
      additions: header[1] === "-" ? 0 : Number(header[1]),
      deletions: header[2] === "-" ? 0 : Number(header[2]),
      diff: untrackedDiffText(patch),
    };
  });

export const expandUntrackedStatusPaths = (
  runner: GitCommandRunner,
  workingDirectory: string,
  statusPath: string,
): Effect.Effect<UntrackedFile[], GitDiffError> =>
  Effect.gen(function* () {
    if (!statusPath) {
      return [];
    }
    const pathStats = yield* Effect.tryPromise({
      try: async () => {
        const entryPath = path.join(workingDirectory, statusPath);
        const entry = await lstat(entryPath);
        // A diff shows the path that a link holds, so a link has no size of a file.
        return entry.isSymbolicLink()
          ? { isDirectory: (await stat(entryPath)).isDirectory(), size: null }
          : { isDirectory: entry.isDirectory(), size: entry.isFile() ? entry.size : null };
      },
      catch: (cause) =>
        toHostOperationError(cause, "git.expandUntrackedStatusPaths.stat", {
          statusPath,
          workingDirectory,
        }),
    }).pipe(Effect.catch(() => Effect.succeed(undefined)));
    if (!pathStats?.isDirectory) {
      return [{ path: statusPath, size: pathStats?.size ?? null }];
    }
    const result = yield* runGitAllowFailure(runner, workingDirectory, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      statusPath,
    ]);
    if (!result.ok) {
      return yield* Effect.fail(
        gitOperationError(
          `git ls-files --others --exclude-standard -- ${statusPath} failed: ${combineOutput(result.stdout, result.stderr)}`,
          "git.ls-files",
        ),
      );
    }
    const filePaths = result.stdout.split("\0").filter(Boolean);
    if (filePaths.length === 0) {
      return yield* Effect.fail(
        gitResourceError(
          `git ls-files --others --exclude-standard -- ${statusPath} returned no files`,
          "git.ls-files",
          statusPath,
        ),
      );
    }
    return filePaths.map((filePath) => ({ path: filePath, size: null }));
  });

export const loadUntrackedDiffs = (
  runner: GitCommandRunner,
  workingDirectory: string,
  files: Map<string, UntrackedFile>,
  fullIndex: boolean,
): Effect.Effect<GitFileDiff[], GitDiffError> =>
  Effect.gen(function* () {
    const batched =
      files.size > SINGLE_READ_LIMIT
        ? yield* loadUntrackedBatches(runner, workingDirectory, files.values(), fullIndex)
        : new Map<string, GitFileDiff>();
    return yield* Effect.forEach(
      files.keys(),
      (filePath) => {
        const diff = batched.get(filePath);
        return diff
          ? Effect.succeed(diff)
          : loadNoIndexDiffPayload(runner, workingDirectory, filePath, fullIndex);
      },
      { concurrency: SINGLE_READ_CONCURRENCY },
    );
  });
