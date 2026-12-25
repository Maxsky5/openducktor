import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { GitFileDiff } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  GIT_OUTPUT_LIMIT_BYTES,
  type GitCommandError,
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
 * does all other conversions itself, in the same way with each index.
 */
const SINGLE_READ_ATTRIBUTES = new Set(["filter", "diff"]);
const SINGLE_READ_SETTINGS = "^diff\\.(external$|default\\.)";
const EXTERNAL_DIFF_VARIABLE = "GIT_EXTERNAL_DIFF";

const BATCH_CONCURRENCY = 4;
/** Files that the host reads from the disk at the same time for one batch. */
const FILE_READ_CONCURRENCY = 8;

/** The size is null when the path is not a file that `stat` can read. */
export type UntrackedFile = { path: string; size: number | null };
type SizedFile = { path: string; size: number };

const readObjectFormat = (runner: GitCommandRunner, workingDirectory: string) =>
  runGitAllowFailure(runner, workingDirectory, ["rev-parse", "--show-object-format"]).pipe(
    Effect.map((result): GitObjectFormat | null => {
      const objectFormat = result.stdout.trim();
      return result.ok && (objectFormat === "sha1" || objectFormat === "sha256")
        ? objectFormat
        : null;
    }),
  );

/** `git config` exits with 1 when no setting matches. It has no exit code when it did not start. */
const hasNoSingleReadSetting = (runner: GitCommandRunner, workingDirectory: string) =>
  runner(workingDirectory, ["config", "--name-only", "--get-regexp", SINGLE_READ_SETTINGS], {
    allowFailure: true,
    unlessEnv: EXTERNAL_DIFF_VARIABLE,
  }).pipe(Effect.map((result) => !result.ok && result.exitCode === 1 && result.stdout === ""));

/**
 * The files without an attribute that needs a single read, or none when Git cannot tell. `--all`
 * lists only the attributes that a path has. A named query also prints `unspecified` for a missing
 * attribute, which equals the text of `filter=unspecified`.
 */
const readPlainFiles = (
  runner: GitCommandRunner,
  workingDirectory: string,
  files: SizedFile[],
  missingIndexFile: string,
) =>
  runner(workingDirectory, ["-c", "core.fsmonitor=false", "check-attr", "--all", "--stdin", "-z"], {
    allowFailure: true,
    stdin: files.map((file) => `${file.path}\0`).join(""),
    // A batch does not see the `.gitattributes` files of the real index either.
    env: { GIT_INDEX_FILE: missingIndexFile },
  }).pipe(
    Effect.map((result) => {
      if (!result.ok) return [];
      const special = new Set<string>();
      const fields = result.stdout.split("\0");
      for (let index = 0; index + 2 < fields.length; index += 3) {
        if (SINGLE_READ_ATTRIBUTES.has(fields[index + 1] ?? "")) special.add(fields[index] ?? "");
      }
      return files.filter((file) => !special.has(file.path));
    }),
  );

/**
 * Groups the files so that the output of one read stays below the output limit of a Git command. A
 * file that needs a read of its own is in no group.
 */
const planBatches = (files: SizedFile[]): SizedFile[][] => {
  const batches: SizedFile[][] = [];
  let room = 0;
  for (const file of files) {
    // A patch adds one byte to each line. Its headers hold the path, with up to 4 bytes for each byte.
    const outputBound = 2 * file.size + 16 * Buffer.byteLength(file.path) + 512;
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

/** Follows the safety rule: the diff of the section, or null when it is not the file on the disk. */
const acceptSection = (
  workingDirectory: string,
  { file, patch, objectId, additions, text }: PatchSection,
  objectFormat: GitObjectFormat,
) =>
  Effect.tryPromise(() => readFile(path.join(workingDirectory, file))).pipe(
    Effect.map((content): GitFileDiff | null => {
      const contentId = createHash(objectFormat)
        .update(`blob ${content.length}\0`)
        .update(content)
        .digest("hex");
      if (!contentId.startsWith(objectId)) return null;
      if (text !== null && !content.equals(Buffer.from(text))) return null;
      return { file, type: "added", additions, deletions: 0, diff: untrackedDiffText(patch) };
    }),
    // The single read reports the error of the file.
    Effect.catch(() => Effect.succeed(null)),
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
    if (!(yield* writeTemporaryIndex(indexFile, encodeIntentToAddIndex(paths, objectFormat)))) {
      return [];
    }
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
        "--no-ext-diff",
        "--no-textconv",
        ...DIFF_PREFIX_OPTIONS,
        ...(fullIndex ? ["--full-index"] : []),
      ],
      // Git before 2.45 ignores GIT_NO_LAZY_FETCH. The index names no object that Git can fetch.
      { allowFailure: true, env: { GIT_INDEX_FILE: indexFile, GIT_NO_LAZY_FETCH: "1" } },
    );
    if (!result.ok) return [];
    const diffs = yield* Effect.forEach(
      parseBatch(result.stdout, files),
      (section) => acceptSection(workingDirectory, section, objectFormat),
      { concurrency: FILE_READ_CONCURRENCY },
    );
    return diffs.filter((diff) => diff !== null);
  });

const writeTemporaryIndex = (indexFile: string, content: Buffer) =>
  Effect.tryPromise(() => writeFile(indexFile, content)).pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  );

/**
 * Reads the untracked files that follow the safety rule with one `git diff` for each batch. A
 * temporary index lists them as new files, so the repository, its index, and its objects stay
 * untouched. The caller reads each file that is not in the result alone. That covers a temporary
 * folder that is missing or full, and it reports the error of a file that Git cannot read.
 */
export const loadUntrackedBatches = (
  runner: GitCommandRunner,
  workingDirectory: string,
  untrackedFiles: Iterable<UntrackedFile>,
  fullIndex: boolean,
): Effect.Effect<Map<string, GitFileDiff>, GitCommandError> =>
  Effect.acquireUseRelease(
    Effect.tryPromise(() => mkdtemp(path.join(tmpdir(), "openducktor-git-index-"))).pipe(
      Effect.catch(() => Effect.succeed(null)),
    ),
    (directory) =>
      Effect.gen(function* () {
        const diffs = new Map<string, GitFileDiff>();
        const files: SizedFile[] = [];
        for (const { path: filePath, size } of untrackedFiles) {
          if (size !== null) files.push({ path: filePath, size });
        }
        if (directory === null || files.length === 0) return diffs;
        const [objectFormat, mayBatch, plainFiles] = yield* Effect.all(
          [
            readObjectFormat(runner, workingDirectory),
            hasNoSingleReadSetting(runner, workingDirectory),
            readPlainFiles(runner, workingDirectory, files, path.join(directory, "missing")),
          ],
          { concurrency: "unbounded" },
        );
        if (objectFormat === null || !mayBatch) return diffs;
        const results = yield* Effect.forEach(
          planBatches(plainFiles),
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
        );
        for (const diff of results.flat()) diffs.set(diff.file, diff);
        return diffs;
      }),
    // A temporary folder that stays behind does not change the result of the read.
    (directory) =>
      directory === null
        ? Effect.void
        : Effect.tryPromise(() => rm(directory, { recursive: true, force: true })).pipe(
            Effect.ignore,
          ),
  );
