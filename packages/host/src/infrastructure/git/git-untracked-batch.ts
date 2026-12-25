import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { GitFileDiff } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  errorMessage,
  HostOperationError,
  type HostOperationErrorAggregate,
} from "../../effect/host-errors";
import {
  GIT_OUTPUT_LIMIT_BYTES,
  type GitCommandError,
  type GitCommandResult,
  type GitCommandRunner,
  runGitAllowFailure,
} from "./git-command-runner";
import { DIFF_PREFIX_OPTIONS, parseDiffGitNewPath } from "./git-diff-header";
import { encodeIntentToAddIndex, type GitObjectFormat } from "./git-intent-to-add-index";

/**
 * Safety rule. The user stages and discards what a diff shows, so a batch must never hide an edit. A
 * batch gives Git a temporary index, so a program that Git starts can see another index than in a
 * single read. The host therefore reads each file from the disk and accepts its patch only when:
 *
 * 1. The object ID in the patch is the ID of a blob with exactly the bytes on the disk. Git shortens
 *    the ID when the caller wants the short form, and then the shown part must match.
 * 2. The text in the patch, if Git shows text, is exactly these bytes.
 *
 * The patch then shows the raw file, whatever filter, attribute, or setting exists or appears during
 * the read. Every other file is read alone.
 *
 * A single read can still show something else than the raw file, when a clean filter, a diff driver,
 * or an external diff program changes it. Files and repositories with one of these get no batch. That
 * keeps the result equal to a single read, and no such program runs with the temporary index. Git
 * does all other conversions itself, in the same way with each index. A `working-tree-encoding` file is
 * read alone too, because its text can grow past the output limit of a batch.
 *
 * These rules select the files of a batch. A command or a temporary file of the batch that fails is no
 * rule: it fails the read with its error.
 */
const SINGLE_READ_ATTRIBUTES = new Set(["filter", "diff", "working-tree-encoding"]);
const SINGLE_READ_SETTINGS = "^diff\\.(external$|default\\.)";
const EXTERNAL_DIFF_VARIABLE = "GIT_EXTERNAL_DIFF";

const BATCH_CONCURRENCY = 4;
/** Files that the host reads from the disk at the same time for one batch. */
const FILE_READ_CONCURRENCY = 8;

/** The size is null when the path is not a file that `stat` can read. */
export type UntrackedFile = { path: string; size: number | null };
type SizedFile = { path: string; size: number };

/** The error of a Git command that the batch needs. Git can warn about each file before its error. */
const gitFailure = (command: string, result: GitCommandResult): HostOperationErrorAggregate => {
  const lines = result.stderr.split(/\r?\n/u).filter((line) => !line.startsWith("warning: "));
  const reason = lines.join("\n").trim() || "Git ended without an error message.";
  return new HostOperationError({
    operation: "git.readUntrackedFiles",
    message: `Could not read the untracked files. git ${command} failed (exit ${result.exitCode ?? "unknown"}): ${reason}\nCorrect this problem, then refresh the changes.`,
  });
};

const temporaryFolderFailure = (action: string) => (cause: unknown) =>
  new HostOperationError({
    operation: "git.readUntrackedFiles",
    message: `Could not read the untracked files. OpenDucktor cannot ${action} in the temporary folder ${tmpdir()}: ${errorMessage(cause)}\nMake sure that this folder exists, that OpenDucktor can write to it, and that the disk has free space. Then refresh the changes.`,
    cause,
  });

/** The format of a temporary index, or null for a format that the host cannot write. */
const readObjectFormat = (runner: GitCommandRunner, workingDirectory: string) =>
  Effect.gen(function* () {
    const result = yield* runGitAllowFailure(runner, workingDirectory, [
      "rev-parse",
      "--show-object-format",
    ]);
    if (!result.ok) return yield* Effect.fail(gitFailure("rev-parse", result));
    const objectFormat = result.stdout.trim();
    return objectFormat === "sha1" || objectFormat === "sha256" ? objectFormat : null;
  });

/** `git config` exits with 1 when no setting matches. */
const hasSingleReadSetting = (runner: GitCommandRunner, workingDirectory: string) =>
  Effect.gen(function* () {
    const result = yield* runner(
      workingDirectory,
      ["config", "--name-only", "--get-regexp", SINGLE_READ_SETTINGS],
      { allowFailure: true, unlessEnv: EXTERNAL_DIFF_VARIABLE },
    );
    if (!result.ok && result.exitCode !== 1) {
      return yield* Effect.fail(gitFailure("config", result));
    }
    return result.ok;
  });

/**
 * The files without an attribute that needs a single read. `--all` lists only the attributes that a
 * path has. A named query also prints `unspecified` for a missing attribute, which equals the text of
 * `filter=unspecified`.
 */
const selectPlainFiles = (runner: GitCommandRunner, workingDirectory: string, files: SizedFile[]) =>
  Effect.gen(function* () {
    const result = yield* runner(
      workingDirectory,
      ["-c", "core.fsmonitor=false", "check-attr", "--all", "--stdin", "-z"],
      {
        allowFailure: true,
        stdin: files.map((file) => `${file.path}\0`).join(""),
        // Git reads a missing index as an empty one. A batch does not see the `.gitattributes` files
        // of the real index either.
        env: { GIT_INDEX_FILE: path.join(tmpdir(), `openducktor-no-index-${randomUUID()}`) },
      },
    );
    if (!result.ok) return yield* Effect.fail(gitFailure("check-attr", result));
    const special = new Set<string>();
    const fields = result.stdout.split("\0");
    for (let index = 0; index + 2 < fields.length; index += 3) {
      if (SINGLE_READ_ATTRIBUTES.has(fields[index + 1] ?? "")) special.add(fields[index] ?? "");
    }
    return files.filter((file) => !special.has(file.path));
  });

/**
 * Groups the files so that the output of one read stays below the output limit of a Git command. A
 * file that needs a read of its own is in no group.
 */
const planBatches = (files: SizedFile[]): SizedFile[][] => {
  const batches: SizedFile[][] = [];
  let room = 0;
  for (const file of files) {
    // The host decodes each byte to at most 3 bytes, because a byte that is not UTF-8 becomes U+FFFD.
    // A line feed adds one plus sign. The headers hold the path, with up to 4 bytes for each byte.
    const outputBound = 3 * file.size + 16 * Buffer.byteLength(file.path) + 512;
    if (outputBound > GIT_OUTPUT_LIMIT_BYTES) continue;
    if (outputBound > room) {
      batches.push([]);
      room = GIT_OUTPUT_LIMIT_BYTES;
    }
    batches.at(-1)?.push(file);
    room -= outputBound;
  }
  return batches.filter((batch) => batch.length > 1);
};

/** The end of the line that starts at `start`, after its line feed. */
const lineEnd = (text: string, start: number): number => {
  const lineFeed = text.indexOf("\n", start);
  return lineFeed < 0 ? text.length : lineFeed + 1;
};

const PATCH_HEADER =
  /(diff --git [^\n]*)\nnew file mode \d+\nindex 0+\.\.([0-9a-f]+)\n(Binary files [^\n]*\n|--- \/dev\/null\n\+\+\+ [^\n]*\n@@ -0,0 \+1(?:,(\d+))? @@\n)?/y;

type PatchSection = {
  file: string;
  /** The patch with its header. */
  patch: string;
  objectId: string;
  additions: number;
  /** The text that the patch shows, or null when it only names a binary file. */
  text: string | null;
};

/** Splits the patch of one batch into the sections of its files. */
const parseBatch = (output: string, files: SizedFile[]): PatchSection[] => {
  // A path that is cut out of the output would keep the whole output in memory.
  const paths = new Map(files.map((file) => [file.path, file.path]));
  const sections: PatchSection[] = [];
  let start = 0;
  while (start < output.length) {
    PATCH_HEADER.lastIndex = start;
    const header = PATCH_HEADER.exec(output);
    // After another shape, no further file has a known patch.
    if (!header) return sections;
    const [headerText, diffLine = "", objectId = "", body = "", lineCount = "1"] = header;
    const additions = body.startsWith("---") ? Number(lineCount) : 0;
    const textStart = start + headerText.length;
    let end = textStart;
    for (let line = 0; line < additions; line += 1) {
      if (output[end] !== "+") return sections;
      end = lineEnd(output, end);
    }
    let text = output.slice(textStart + 1, end).replaceAll("\n+", "\n");
    if (additions > 0 && output.startsWith("\\ ", end)) {
      text = text.slice(0, -1);
      end = lineEnd(output, end);
    }
    const file = paths.get(parseDiffGitNewPath(diffLine) ?? "");
    if (file !== undefined) {
      sections.push({
        file,
        patch: output.slice(start, end),
        objectId,
        additions,
        text: body.startsWith("Binary") ? null : text,
      });
    }
    start = end;
  }
  return sections;
};

/** The file disappeared during the read, or a folder took its place. */
const isMissingFile = (cause: unknown): boolean =>
  cause instanceof Error &&
  "code" in cause &&
  (cause.code === "ENOENT" || cause.code === "ENOTDIR" || cause.code === "EISDIR");

/** Follows the safety rule: the diff of the section, or null when it is not the file on the disk. */
const acceptSection = (
  workingDirectory: string,
  { file, patch, objectId, additions, text }: PatchSection,
  objectFormat: GitObjectFormat,
) =>
  Effect.tryPromise({
    try: () => readFile(path.join(workingDirectory, file)),
    catch: (cause) => cause,
  }).pipe(
    Effect.map((content): GitFileDiff | null => {
      const contentId = createHash(objectFormat)
        .update(`blob ${content.length}\0`)
        .update(content)
        .digest("hex");
      if (!contentId.startsWith(objectId)) return null;
      if (text !== null && !content.equals(Buffer.from(text))) return null;
      return { file, type: "added", additions, deletions: 0, diff: untrackedDiffText(patch) };
    }),
    Effect.catch((cause) =>
      isMissingFile(cause)
        ? Effect.succeed(null)
        : Effect.fail(
            new HostOperationError({
              operation: "git.readUntrackedFiles",
              message: `Could not read the untracked file ${file}: ${errorMessage(cause)}\nCorrect this problem, then refresh the changes.`,
              cause,
            }),
          ),
    ),
  );

/** Keeps the line endings and the final blank line of the existing FileDiff contract. */
export const untrackedDiffText = (patch: string): string => `${patch.replace(/\r?\n/g, "\n")}\n`;

const readBatch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  files: SizedFile[],
  objectFormat: GitObjectFormat,
  fullIndex: boolean,
  indexFile: string,
) =>
  Effect.gen(function* () {
    const paths = files.map((file) => file.path);
    yield* Effect.tryPromise({
      try: () => writeFile(indexFile, encodeIntentToAddIndex(paths, objectFormat)),
      catch: temporaryFolderFailure("write a Git index"),
    });
    const result = yield* runner(
      workingDirectory,
      [
        // A single read takes the file mode from the disk.
        "-c",
        "core.fileMode=true",
        "-c",
        "core.fsmonitor=false",
        // With a sparse index, Git writes tree objects into the repository.
        "-c",
        "index.sparse=false",
        "diff",
        "--patch",
        "--no-renames",
        // Git reports a file that disappeared as deleted. Without this filter, it looks for the old
        // content of that file and fails. The missing file is then read alone.
        "--diff-filter=A",
        "--no-ext-diff",
        "--no-textconv",
        ...DIFF_PREFIX_OPTIONS,
        ...(fullIndex ? ["--full-index"] : []),
      ],
      // Git before 2.45 ignores GIT_NO_LAZY_FETCH. The index names no object that Git can fetch.
      { allowFailure: true, env: { GIT_INDEX_FILE: indexFile, GIT_NO_LAZY_FETCH: "1" } },
    );
    if (!result.ok) return yield* Effect.fail(gitFailure("diff", result));
    const diffs = yield* Effect.forEach(
      parseBatch(result.stdout, files),
      (section) => acceptSection(workingDirectory, section, objectFormat),
      { concurrency: FILE_READ_CONCURRENCY },
    );
    return diffs.filter((diff) => diff !== null);
  });

/**
 * Reads the untracked files that the rules allow with one `git diff` for each batch. A temporary index
 * lists them as new files, so the repository, its index, and its objects stay untouched. The caller
 * reads each file that is not in the result alone.
 */
export const loadUntrackedBatches = (
  runner: GitCommandRunner,
  workingDirectory: string,
  untrackedFiles: Iterable<UntrackedFile>,
  fullIndex: boolean,
): Effect.Effect<Map<string, GitFileDiff>, GitCommandError> =>
  Effect.gen(function* () {
    const files: SizedFile[] = [];
    for (const { path: filePath, size } of untrackedFiles) {
      if (size !== null) files.push({ path: filePath, size });
    }
    if (files.length === 0) return new Map();
    const [objectFormat, needsSingleReads, plainFiles] = yield* Effect.all(
      [
        readObjectFormat(runner, workingDirectory),
        hasSingleReadSetting(runner, workingDirectory),
        selectPlainFiles(runner, workingDirectory, files),
      ],
      { concurrency: "unbounded" },
    );
    const batches = planBatches(plainFiles);
    if (objectFormat === null || needsSingleReads || batches.length === 0) return new Map();
    const results = yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => mkdtemp(path.join(tmpdir(), "openducktor-git-index-")),
        catch: temporaryFolderFailure("create a folder"),
      }),
      (directory) =>
        Effect.forEach(
          batches,
          (batch, index) =>
            readBatch(
              runner,
              workingDirectory,
              batch,
              objectFormat,
              fullIndex,
              path.join(directory, `index-${index}`),
            ),
          { concurrency: BATCH_CONCURRENCY },
        ),
      // The diffs are complete, so a folder that stays behind is a warning in the log.
      (directory) =>
        Effect.tryPromise({
          try: () => rm(directory, { recursive: true, force: true }),
          catch: errorMessage,
        }).pipe(
          Effect.catch((reason) =>
            Effect.logWarning(`Could not remove the temporary Git index ${directory}: ${reason}`),
          ),
        ),
    );
    return new Map(results.flat().map((diff) => [diff.file, diff]));
  });
