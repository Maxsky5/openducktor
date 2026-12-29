import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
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
  type GitCommandError,
  type GitCommandResult,
  type GitCommandRunner,
} from "./git-command-runner";
import { createPatchReader, listPatch, type PatchBudget } from "./git-patch-stream";
import { quoteGitPath } from "./git-quoted-path";

/**
 * Safety rule. The user stages and discards what a diff shows, so a batch must never hide an edit. The
 * host reads each file from the disk and shows exactly these bytes as added lines. It uses this diff
 * only when `git hash-object` gives the object ID of the same bytes. Git then converts nothing in the
 * file, and a single read shows the same text.
 *
 * A single read can also show something else than the content that Git stores, or show it in another
 * form. These files and repositories get no batch:
 *
 * - A file with a `diff` attribute, and a repository with one of the settings below or with
 *   `GIT_EXTERNAL_DIFF`.
 * - A file with a `filter` attribute, so that its program does not run two times.
 * - A link, a file that is too large, and text that is not UTF-8.
 *
 * These rules select the files. A command that fails is no rule: it fails the read with its error.
 */
const SINGLE_READ_ATTRIBUTES = new Set(["filter", "diff"]);
const EXTERNAL_DIFF_VARIABLE = "GIT_EXTERNAL_DIFF";
const SETTINGS =
  "^(diff\\.(external|orderfile|default\\..*)|color\\.(ui|diff)|core\\.(quotepath|bigfilethreshold)|extensions\\.objectformat)$";
const FALSE_VALUES = new Set(["false", "no", "off", "0", ""]);

const FILE_READ_CONCURRENCY = 8;
/** Git shows no text for a file with a NUL byte in this first part. */
const BINARY_CHECK_BYTES = 8000;

/**
 * `isFile` is false for a link and for a path that the host cannot find. A nested repository and a
 * link to a folder have a `diff`, because `git diff --no-index` looks for a file inside them.
 */
export type UntrackedFile = { path: string; isFile: boolean; diff?: GitFileDiff };

/** The error of a Git command that the batch needs. Git can warn about each file before its error. */
const gitFailure = (command: string, result: GitCommandResult): HostOperationErrorAggregate => {
  const lines = result.stderr.split(/\r?\n/u).filter((line) => !line.startsWith("warning: "));
  const reason = lines.join("\n").trim() || "Git ended without an error message.";
  return new HostOperationError({
    operation: "git.readUntrackedFiles",
    message: `Could not read the untracked files. git ${command} failed (exit ${result.exitCode ?? "unknown"}): ${reason}\nCorrect this problem, then refresh the changes.`,
  });
};

type DiffSettings = { objectFormat: "sha1" | "sha256"; quoteNonAscii: boolean };

/** The settings that change a new-file diff, or null when a setting needs single reads. */
const readDiffSettings = (runner: GitCommandRunner, workingDirectory: string) =>
  Effect.gen(function* () {
    const result = yield* runner(workingDirectory, ["config", "-z", "--get-regexp", SETTINGS], {
      allowFailure: true,
      unlessEnv: EXTERNAL_DIFF_VARIABLE,
    });
    // `git config` exits with 1 when no setting matches.
    if (!result.ok && result.exitCode !== 1) {
      return yield* Effect.fail(gitFailure("config", result));
    }
    // Without output, the command did not start, because the variable is set.
    if (result.ok && result.stdout === "") return null;
    const settings: DiffSettings = { objectFormat: "sha1", quoteNonAscii: true };
    for (const record of result.stdout.split("\0").filter(Boolean)) {
      const valueStart = record.indexOf("\n");
      const name = valueStart < 0 ? record : record.slice(0, valueStart);
      const value = valueStart < 0 ? "true" : record.slice(valueStart + 1).toLowerCase();
      if (name === "extensions.objectformat") {
        settings.objectFormat = value === "sha256" ? "sha256" : "sha1";
      } else if (name === "core.quotepath") {
        settings.quoteNonAscii = !FALSE_VALUES.has(value);
      } else if (!name.startsWith("color.") || value === "always") {
        return null;
      }
    }
    return settings;
  });

/**
 * The files without an attribute that needs a single read. `--all` lists only the attributes that a
 * path has. A named query also prints `unspecified` for a missing attribute, which equals the text of
 * `filter=unspecified`.
 */
const selectPlainPaths = (runner: GitCommandRunner, workingDirectory: string, paths: string[]) =>
  Effect.gen(function* () {
    const result = yield* runner(
      workingDirectory,
      ["-c", "core.fsmonitor=false", "check-attr", "--all", "--stdin", "-z"],
      {
        allowFailure: true,
        stdin: paths.map((filePath) => `${filePath}\0`).join(""),
        // Git reads a missing index as an empty one. A single read does not see the `.gitattributes`
        // files of the index either.
        env: { GIT_INDEX_FILE: path.join(tmpdir(), `openducktor-no-index-${randomUUID()}`) },
      },
    );
    if (!result.ok) return yield* Effect.fail(gitFailure("check-attr", result));
    const special = new Set<string>();
    const fields = result.stdout.split("\0");
    for (let index = 0; index + 2 < fields.length; index += 3) {
      if (SINGLE_READ_ATTRIBUTES.has(fields[index + 1] ?? "")) special.add(fields[index] ?? "");
    }
    return paths.filter((filePath) => !special.has(filePath));
  });

/** Match Git without building a string or an array of all the added lines. */
export const writePatchBody = (
  write: (chunk: Buffer) => void,
  label: string,
  content: Buffer,
): number => {
  if (content.length === 0) return 0;
  if (content.subarray(0, BINARY_CHECK_BYTES).includes(0)) {
    write(Buffer.from(`Binary files /dev/null and ${label} differ\n`));
    return 0;
  }
  const endsWithNewline = content.at(-1) === 10;
  let additions = endsWithNewline ? 0 : 1;
  for (let i = 0; i < content.length; i++) {
    if (content[i] === 10) additions++;
  }
  // Git ends a path that has a space with a tab.
  write(
    Buffer.from(
      `--- /dev/null\n+++ ${label}${label.includes(" ") ? "\t" : ""}\n@@ -0,0 +1${additions === 1 ? "" : `,${additions}`} @@\n`,
    ),
  );
  for (let start = 0; start < content.length; start += 32 * 1024) {
    const end = Math.min(start + 32 * 1024, content.length);
    // Each byte can start a line and need a plus sign.
    const block = Buffer.allocUnsafe(2 * (end - start));
    let offset = 0;
    for (let i = start; i < end; i++) {
      if (i === 0 || content[i - 1] === 10) block[offset++] = 43;
      block[offset++] = content[i]!;
    }
    write(block.subarray(0, offset));
  }
  if (!endsWithNewline) write(Buffer.from("\n\\ No newline at end of file\n"));
  return additions;
};

/** A larger file goes directly to the streaming Git read. */
const MAX_BATCH_FILE_BYTES = 8 * 1024 * 1024;

/** The file disappeared during the read, or a folder or a link took its place. */
const CHANGED_FILE_CODES = new Set(["ENOENT", "ENOTDIR", "EISDIR", "ELOOP"]);

/** Reads one file from the disk, or returns null when a rule needs a single read. */
const readPlainFile = (
  workingDirectory: string,
  filePath: string,
  { objectFormat, quoteNonAscii }: DiffSettings,
) =>
  Effect.tryPromise({
    try: async () => {
      const handle = await open(
        path.join(workingDirectory, filePath),
        // Windows has no O_NOFOLLOW.
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      );
      try {
        const stats = await handle.stat();
        if (!stats.isFile() || stats.size > MAX_BATCH_FILE_BYTES) return null;
        const content = await handle.readFile();
        const isBinary = content.subarray(0, BINARY_CHECK_BYTES).includes(0);
        if (content.length > MAX_BATCH_FILE_BYTES || (!isBinary && !isUtf8(content))) {
          return null;
        }
        const objectId = createHash(objectFormat)
          .update(`blob ${content.length}\0`)
          .update(content)
          .digest("hex");
        const label = quoteGitPath(`b/${filePath}`, quoteNonAscii);
        const mode = (stats.mode & 0o100) === 0 ? "100644" : "100755";
        const header = `diff --git ${quoteGitPath(`a/${filePath}`, quoteNonAscii)} ${label}\nnew file mode ${mode}`;
        return { path: filePath, objectId, header, label, content };
      } finally {
        await handle.close();
      }
    },
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof Error && "code" in cause && CHANGED_FILE_CODES.has(String(cause.code))
        ? Effect.succeed(null)
        : Effect.fail(
            new HostOperationError({
              operation: "git.readUntrackedFiles",
              message: `Could not read the untracked file ${filePath}: ${errorMessage(cause)}\nCorrect this problem, then refresh the changes.`,
              cause,
            }),
          ),
    ),
  );

/** The object IDs that Git gives the files after its own conversions. It writes no object. */
const readGitObjectIds = (runner: GitCommandRunner, workingDirectory: string, paths: string[]) =>
  Effect.gen(function* () {
    const result = yield* runner(workingDirectory, ["hash-object", "--stdin-paths"], {
      allowFailure: true,
      stdin: paths.map((filePath) => `${quoteGitPath(filePath, false)}\n`).join(""),
    });
    if (!result.ok) return yield* Effect.fail(gitFailure("hash-object", result));
    return result.stdout.split(/\r?\n/u);
  });

/** The length that Git gives a short object ID in this repository. */
const readShortIdLength = (runner: GitCommandRunner, workingDirectory: string, objectId: string) =>
  Effect.gen(function* () {
    const result = yield* runner(workingDirectory, ["rev-parse", "--short", objectId], {
      allowFailure: true,
    });
    if (!result.ok) return yield* Effect.fail(gitFailure("rev-parse", result));
    return result.stdout.trim().length;
  });

/**
 * Reads the untracked files that the rules allow with a fixed number of Git commands. It changes
 * nothing in the repository. The caller reads each file that is not in the result alone.
 */
export const loadUntrackedBatch = (
  runner: GitCommandRunner,
  workingDirectory: string,
  untrackedFiles: Iterable<UntrackedFile>,
  fullIndex: boolean,
  budget: PatchBudget,
): Effect.Effect<Map<string, GitFileDiff>, GitCommandError> =>
  Effect.gen(function* () {
    const diffs = new Map<string, GitFileDiff>();
    const candidates = [...untrackedFiles].filter((file) => file.isFile).map((file) => file.path);
    if (candidates.length === 0) return diffs;
    const [settings, paths] = yield* Effect.all(
      [
        readDiffSettings(runner, workingDirectory),
        selectPlainPaths(runner, workingDirectory, candidates),
      ],
      { concurrency: "unbounded" },
    );
    if (settings === null) return diffs;
    // Keep at most one group of file bodies until their patches enter the list budget.
    const ids = new Map<string, string>();
    let idLength: number | undefined;
    for (let i = 0; i < paths.length; i += FILE_READ_CONCURRENCY) {
      const read = yield* Effect.forEach(
        paths.slice(i, i + FILE_READ_CONCURRENCY),
        (filePath) => readPlainFile(workingDirectory, filePath, settings),
        { concurrency: FILE_READ_CONCURRENCY },
      );
      for (const entry of read) {
        if (!entry) continue;
        const { path: file, objectId, header, label, content: data } = entry;
        idLength ??= fullIndex
          ? objectId.length
          : yield* readShortIdLength(runner, workingDirectory, objectId);
        const index = `${"0".repeat(idLength)}..${objectId.slice(0, idLength)}`;
        const reader = createPatchReader();
        reader.write(Buffer.from(`${header}\nindex ${index}\n`));
        const additions = writePatchBody(reader.write, label, data);
        const content = listPatch(reader.finish(), budget, { untracked: true });
        ids.set(file, objectId);
        diffs.set(file, { file, type: "added", additions, deletions: 0, ...content });
      }
    }
    const files = [...ids.keys()];
    if (files.length) {
      const gitObjectIds = yield* readGitObjectIds(runner, workingDirectory, files);
      for (const [index, file] of files.entries()) {
        if (gitObjectIds[index] !== ids.get(file)) diffs.delete(file);
      }
    }
    return diffs;
  });
