import { lstat, readlink, stat } from "node:fs/promises";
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
import {
  loadUntrackedBatch,
  patchBody,
  type UntrackedFile,
  untrackedDiffText,
} from "./git-untracked-batch";
import { quoteGitPath } from "./git-quoted-path";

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

/** Shows the target of a link to a folder, as Git shows it after the link is staged. */
const folderLinkDiff = (file: string, target: string): GitFileDiff => {
  const label = quoteGitPath(`b/${file}`, true);
  const { additions, body } = patchBody(label, Buffer.from(target));
  const header = `diff --git ${quoteGitPath(`a/${file}`, true)} ${label}\nnew file mode 120000`;
  const diff = untrackedDiffText(`${header}\n${body}`);
  return { file, type: "added", additions, deletions: 0, diff };
};

/** Git lists a nested repository as one entry and does not read its files. */
const nestedRepositoryDiff = (file: string): GitFileDiff => ({
  file,
  type: "added",
  additions: 0,
  deletions: 0,
  diff: "",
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
        // A diff shows the path that a link holds, so a link is no file here.
        return entry.isSymbolicLink() && (await stat(entryPath)).isDirectory()
          ? { isDirectory: false, isFile: false, folderLinkTarget: await readlink(entryPath) }
          : { isDirectory: entry.isDirectory(), isFile: entry.isFile() };
      },
      catch: (cause) =>
        toHostOperationError(cause, "git.expandUntrackedStatusPaths.stat", {
          statusPath,
          workingDirectory,
        }),
    }).pipe(Effect.catch(() => Effect.succeed(undefined)));
    if (pathStats?.folderLinkTarget !== undefined) {
      const diff = folderLinkDiff(statusPath, pathStats.folderLinkTarget);
      return [{ path: statusPath, isFile: false, diff }];
    }
    if (!pathStats?.isDirectory) {
      return [{ path: statusPath, isFile: pathStats?.isFile ?? false }];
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
    return filePaths.map((filePath) => {
      if (!filePath.endsWith("/")) return { path: filePath, isFile: false };
      const repositoryPath = filePath.slice(0, -1);
      return { path: repositoryPath, isFile: false, diff: nestedRepositoryDiff(repositoryPath) };
    });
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
        ? yield* loadUntrackedBatch(runner, workingDirectory, files.values(), fullIndex)
        : new Map<string, GitFileDiff>();
    return yield* Effect.forEach(
      files.values(),
      ({ path: filePath, diff: folderDiff }) => {
        const diff = folderDiff ?? batched.get(filePath);
        return diff
          ? Effect.succeed(diff)
          : loadNoIndexDiffPayload(runner, workingDirectory, filePath, fullIndex);
      },
      { concurrency: SINGLE_READ_CONCURRENCY },
    );
  });
