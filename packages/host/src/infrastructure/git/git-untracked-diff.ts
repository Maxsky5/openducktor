import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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
import {
  combineOutput,
  GIT_OUTPUT_LIMIT_BYTES,
  type GitCommandRunner,
  runGitAllowFailure,
} from "./git-command-runner";
import { DIFF_PREFIX_OPTIONS, parseDiffGitNewPath } from "./git-diff-header";
import { encodeIntentToAddIndex } from "./git-intent-to-add-index";
import { type GitObjectFormat, readObjectFormat } from "./git-object-format";

export type GitDiffError =
  | HostOperationErrorAggregate
  | HostResourceErrorAggregate
  | HostValidationErrorAggregate;

/** Untracked files up to this count are read alone, in one parallel step without a temporary index. */
const SINGLE_READ_LIMIT = 4;
const UNTRACKED_READ_CONCURRENCY = 4;

const gitOperationError = (message: string, operation: string): HostOperationError =>
  new HostOperationError({ message, operation });
const gitResourceError = (
  message: string,
  operation: string,
  resource: string,
): HostResourceError => new HostResourceError({ message, operation, resource });

/** Keeps the line endings and the final blank line of the existing FileDiff contract. */
const fileDiffText = (patch: string): string => `${patch.replace(/\r?\n/g, "\n")}\n`;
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
      diff: fileDiffText(patch),
    };
  });

/** The size is null when the path is not a file that `stat` can read. */
export type UntrackedFile = { path: string; size: number | null };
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
      try: () => stat(path.join(workingDirectory, statusPath)),
      catch: (cause) =>
        toHostOperationError(cause, "git.expandUntrackedStatusPaths.stat", {
          statusPath,
          workingDirectory,
        }),
    }).pipe(Effect.catch(() => Effect.succeed(undefined)));
    if (!pathStats?.isDirectory()) {
      return [{ path: statusPath, size: pathStats?.isFile() ? pathStats.size : null }];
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

/**
 * Groups the files so that the output of one read stays below the output limit of a Git command. A
 * file that needs a read of its own is in no group.
 */
const planUntrackedBatches = (files: Iterable<UntrackedFile>): string[][] => {
  const batches: string[][] = [];
  let room = 0;
  for (const file of files) {
    if (file.size === null) continue;
    // A patch adds one byte to each line. Its headers hold the path, with up to 4 bytes for each byte.
    const outputBound = 2 * file.size + 24 * Buffer.byteLength(file.path) + 512;
    if (outputBound > GIT_OUTPUT_LIMIT_BYTES) continue;
    if (outputBound > room) {
      batches.push([]);
      room = GIT_OUTPUT_LIMIT_BYTES;
    }
    batches.at(-1)?.push(file.path);
    room -= outputBound;
  }
  return batches.filter((batch) => batch.length > 1);
};

/**
 * Reads the output of `git diff --numstat -z --patch` for new files. Git writes both parts in the
 * same order. The result is null when a file has no plain new-file patch, for example because the
 * file is gone or an external diff driver wrote its part.
 */
const parseAddedFiles = (output: string, fileCount: number): Map<string, GitFileDiff> | null => {
  const numstatRecord = /(\d+|-)\t(\d+|-)\t([^\0]+)\0/y;
  const patchHeader =
    /(diff --git [^\n]*)\nnew file mode \d+\nindex [^\n]*\n(?:Binary files [^\n]*\n|--- [^\n]*\n\+\+\+ [^\n]*\n@@ -0,0 \+1(?:,(\d+))? @@\n(?=\+))?/y;
  const files: Array<Pick<GitFileDiff, "file" | "additions" | "deletions">> = [];
  let offset = 0;
  for (let record = numstatRecord.exec(output); record; record = numstatRecord.exec(output)) {
    files.push({
      file: record[3] ?? "",
      additions: Number.parseInt(record[1] ?? "", 10) || 0,
      deletions: Number.parseInt(record[2] ?? "", 10) || 0,
    });
    offset = numstatRecord.lastIndex;
  }
  if (files.length !== fileCount || output[offset] !== "\0") return null;
  offset += 1;
  const diffs = new Map<string, GitFileDiff>();
  for (const { file, additions, deletions } of files) {
    patchHeader.lastIndex = offset;
    const header = patchHeader.exec(output);
    if (!header || parseDiffGitNewPath(header[1] ?? "") !== file) return null;
    let end = patchHeader.lastIndex;
    if (header[0].endsWith(" @@\n")) {
      for (let line = Number(header[2] ?? 1); line > 0; line -= 1) {
        if (output[end] !== "+") return null;
        end = output.indexOf("\n", end) + 1;
      }
      if (output.startsWith("\\ ", end)) end = output.indexOf("\n", end) + 1;
    }
    diffs.set(file, {
      file,
      type: "added",
      additions,
      deletions,
      diff: fileDiffText(output.slice(offset, end)),
    });
    offset = end;
  }
  return offset === output.length ? diffs : null;
};

/**
 * Reads many untracked files with one Git command. A temporary index lists them as new files, so the
 * repository, its index, and its objects stay untouched. The result is null when Git cannot read the
 * batch as a whole.
 */
const loadUntrackedBatch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  files: string[],
  objectFormat: GitObjectFormat,
  fullIndex: boolean,
): Effect.Effect<Map<string, GitFileDiff> | null, GitDiffError> =>
  Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => mkdtemp(path.join(tmpdir(), "openducktor-git-index-")),
      catch: (cause) => toHostOperationError(cause, "git.untrackedIndex.create"),
    }),
    (directory) =>
      Effect.gen(function* () {
        const indexPath = path.join(directory, "index");
        yield* Effect.tryPromise({
          try: () => writeFile(indexPath, encodeIntentToAddIndex(files, objectFormat)),
          catch: (cause) => toHostOperationError(cause, "git.untrackedIndex.write"),
        });
        const result = yield* runner(
          workingDirectory,
          [
            // As `--no-index` does, read the file mode from the disk and start no file system monitor.
            "-c",
            "core.fileMode=true",
            "-c",
            "core.fsmonitor=false",
            "diff",
            "--numstat",
            "-z",
            "--patch",
            "--no-renames",
            ...DIFF_PREFIX_OPTIONS,
            ...(fullIndex ? ["--full-index"] : []),
          ],
          { allowFailure: true, env: { GIT_INDEX_FILE: indexPath } },
        );
        return result.ok ? parseAddedFiles(result.stdout, files.length) : null;
      }),
    (directory) =>
      Effect.tryPromise({
        try: () => rm(directory, { recursive: true, force: true }),
        catch: (cause) => toHostOperationError(cause, "git.untrackedIndex.remove", { directory }),
      }),
  );

export const loadUntrackedDiffs = (
  runner: GitCommandRunner,
  workingDirectory: string,
  files: Map<string, UntrackedFile>,
  fullIndex: boolean,
): Effect.Effect<GitFileDiff[], GitDiffError> =>
  Effect.gen(function* () {
    const batches = files.size > SINGLE_READ_LIMIT ? planUntrackedBatches(files.values()) : [];
    const batched = new Map<string, GitFileDiff>();
    if (batches.length > 0) {
      const objectFormat = yield* readObjectFormat(runner, workingDirectory);
      const results = yield* Effect.forEach(
        batches,
        (batch) => loadUntrackedBatch(runner, workingDirectory, batch, objectFormat, fullIndex),
        { concurrency: UNTRACKED_READ_CONCURRENCY },
      );
      for (const diffs of results) {
        for (const [file, diff] of diffs ?? []) batched.set(file, diff);
      }
    }
    // A file that no batch holds is read alone. That read also reports the error of its file.
    return yield* Effect.forEach(
      files.keys(),
      (filePath) => {
        const diff = batched.get(filePath);
        return diff
          ? Effect.succeed(diff)
          : loadNoIndexDiffPayload(runner, workingDirectory, filePath, fullIndex);
      },
      { concurrency: UNTRACKED_READ_CONCURRENCY },
    );
  });
