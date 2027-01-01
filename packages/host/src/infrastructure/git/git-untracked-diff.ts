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
  isPathNotFoundError,
  nodeErrorCode,
  toHostOperationError,
} from "../../effect/host-errors";
import { combineOutput, type GitCommandRunner } from "./git-command-runner";
import { DIFF_PREFIX_OPTIONS } from "./git-diff-header";
import { createPatchReader, listPatch, type PatchBudget } from "./git-patch-stream";
import { quoteGitPath } from "./git-quoted-path";
import { streamGit } from "./git-stream";
import { loadUntrackedBatch, type UntrackedFile, writePatchBody } from "./git-untracked-batch";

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

export const loadNoIndexDiffPayload = (
  runner: GitCommandRunner,
  workingDirectory: string,
  filePath: string,
  fullIndex: boolean,
  display = false,
) =>
  Effect.gen(function* () {
    const reader = createPatchReader(display);
    let prefix = Buffer.alloc(0);
    let readingPatch = false;
    const consume = (chunk: Buffer) => {
      if (readingPatch) {
        reader.write(chunk);
        return;
      }
      const bytes = Buffer.concat([prefix, chunk]);
      const separator = bytes.indexOf("\0\0");
      if (separator < 0) {
        // A missing header must not turn a malformed diff into an unbounded buffer.
        prefix = bytes.subarray(0, Buffer.byteLength(filePath) + 128);
        return;
      }
      prefix = bytes.subarray(0, separator + 2);
      readingPatch = true;
      reader.write(bytes.subarray(separator + 2));
    };
    const result = yield* streamGit(
      runner,
      workingDirectory,
      [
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
      ],
      consume,
    );
    if (!result.ok && result.exitCode !== 1) {
      const commandDescription = `git diff --no-index --numstat -z --patch -- /dev/null ${filePath}`;
      return yield* Effect.fail(
        gitOperationError(
          `${commandDescription} failed (exit ${result.exitCode ?? "unknown"}): ${combineOutput(result.stdout, result.stderr)}`,
          commandDescription,
        ),
      );
    }
    const output = prefix.toString();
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
    const patch = reader.finish();
    if (
      !header ||
      file !== filePath ||
      output[offset] !== "\0" ||
      !patch.text.startsWith("diff --git ")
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
      type: "added" as const,
      additions: header[1] === "-" ? 0 : Number(header[1]),
      deletions: header[2] === "-" ? 0 : Number(header[2]),
      patch,
    };
  });

/** Shows the target of a link to a folder, as Git shows it after the link is staged. */
const folderLinkDiff = (file: string, target: string): GitFileDiff => {
  const label = quoteGitPath(`b/${file}`, true);
  const reader = createPatchReader();
  const header = `diff --git ${quoteGitPath(`a/${file}`, true)} ${label}\nnew file mode 120000`;
  reader.write(Buffer.from(`${header}\n`));
  const additions = writePatchBody(reader.write, label, Buffer.from(target));
  const diff = reader.finish().text + "\n";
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

/** The `catch` of a read that gives null for a path that does not exist. */
export const missingPath = (cause: unknown) => {
  if (isPathNotFoundError(cause)) return null;
  throw cause;
};

/** Git can show the link itself even when the target cannot be resolved. */
const linksToDirectory = async (entryPath: string): Promise<boolean> => {
  try {
    return (await stat(entryPath)).isDirectory();
  } catch (cause) {
    const code = nodeErrorCode(cause);
    if (isPathNotFoundError(cause) || code === "ELOOP" || code === "EACCES") return false;
    throw cause;
  }
};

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
        const entry = await lstat(entryPath).catch(missingPath);
        if (!entry) return null;
        return entry.isSymbolicLink() && (await linksToDirectory(entryPath))
          ? { isDirectory: false, isFile: false, folderLinkTarget: await readlink(entryPath) }
          : { isDirectory: entry.isDirectory(), isFile: entry.isFile() };
      },
      catch: (cause) =>
        toHostOperationError(cause, "git.expandUntrackedStatusPaths.stat", {
          statusPath,
          workingDirectory,
        }),
    });
    if (!pathStats) return [];
    if (pathStats.folderLinkTarget !== undefined) {
      const diff = folderLinkDiff(statusPath, pathStats.folderLinkTarget);
      return [{ path: statusPath, isFile: false, diff }];
    }
    if (!pathStats.isDirectory) {
      return [{ path: statusPath, isFile: pathStats.isFile }];
    }
    const result = yield* runner(
      workingDirectory,
      ["ls-files", "--others", "--exclude-standard", "-z", "--", statusPath],
      { allowFailure: true, records: true },
    );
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
  budget: PatchBudget,
): Effect.Effect<GitFileDiff[], GitDiffError> =>
  Effect.gen(function* () {
    const batched =
      files.size > SINGLE_READ_LIMIT
        ? yield* loadUntrackedBatch(runner, workingDirectory, files.values(), fullIndex, budget)
        : new Map<string, GitFileDiff>();
    for (const { path, diff } of files.values()) {
      if (diff) batched.set(path, diff);
    }
    // Admit patches in path order, independently of the completion order of Git processes.
    const singles = [...files.keys()].filter((file) => !batched.has(file));
    for (let i = 0; i < singles.length; i += SINGLE_READ_CONCURRENCY) {
      const group = yield* Effect.forEach(
        singles.slice(i, i + SINGLE_READ_CONCURRENCY),
        (file) => loadNoIndexDiffPayload(runner, workingDirectory, file, fullIndex),
        { concurrency: SINGLE_READ_CONCURRENCY },
      );
      for (const { patch, ...entry } of group)
        batched.set(entry.file, { ...entry, ...listPatch(patch, budget, { untracked: true }) });
    }
    return [...batched.values()];
  });
