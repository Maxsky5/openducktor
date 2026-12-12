import { createHash, randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { ABSENT_FILE_REVISION } from "@openducktor/contracts";
import { Effect } from "effect";
import { pathStartsWith } from "@openducktor/path-support";
import {
  type CheckoutFiles,
  RepositoryFileConflictError,
  RepositoryFileError,
  type RepositoryFileRead,
  type MachineRepositoryFilesPort,
} from "../../ports/repository-files-port";
import { errorMessage, isPathNotFoundError } from "../../effect/host-errors";
import { createSerialGate } from "../../effect/serial-gate";
import { readBoundedFileBytes } from "./bounded-file-read";
import { hasErrorCode } from "./filesystem-error-code";

/** The largest shared file that the host reads or writes. */
const MAX_REPOSITORY_FILE_BYTES = 1024 * 1024;

const isInside = (root: string, candidate: string): boolean => pathStartsWith(candidate, root);

const fail = (relativePath: string, message: string, nextAction: string, cause?: unknown) =>
  new RepositoryFileError({ path: relativePath, message, nextAction, cause });

const ioFailure = (relativePath: string, cause: unknown) =>
  fail(
    relativePath,
    `OpenDucktor cannot access ${relativePath}: ${errorMessage(cause)}`,
    "Check the file permissions, then try again.",
    cause,
  );

const outside = (relativePath: string) =>
  fail(
    relativePath,
    `${relativePath} resolves outside the repository.`,
    "Replace the link with a file inside the repository.",
  );

export const repositoryFileRevisionOf = (bytes: Uint8Array | string): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const decoder = new TextDecoder("utf-8", { fatal: true });

/** The nearest existing ancestor of a missing path must resolve inside the root. */
const requireMissingPathInside = async (root: string, absolutePath: string, relative: string) => {
  let ancestor = path.dirname(absolutePath);
  for (;;) {
    try {
      const real = await realpath(ancestor);
      if (!isInside(root, real)) throw outside(relative);
      return;
    } catch (cause) {
      if (cause instanceof RepositoryFileError) throw cause;
      if (!isPathNotFoundError(cause)) throw ioFailure(relative, cause);
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw ioFailure(relative, cause);
      ancestor = parent;
    }
  }
};

type ResolvedEntry =
  | { readonly kind: "missing" }
  | { readonly kind: "entry"; readonly realPath: string; readonly isDirectory: boolean };

const resolveEntry = async (root: string, relative: string): Promise<ResolvedEntry> => {
  const absolutePath = path.join(root, relative);
  if (!isInside(root, absolutePath)) throw outside(relative);
  try {
    await lstat(absolutePath);
  } catch (cause) {
    if (!isPathNotFoundError(cause)) throw ioFailure(relative, cause);
    await requireMissingPathInside(root, absolutePath, relative);
    return { kind: "missing" };
  }
  let realPath: string;
  try {
    realPath = await realpath(absolutePath);
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT"))
      throw fail(
        relative,
        `${relative} is a link to a file that does not exist.`,
        "Remove the link or point it to a file inside the repository.",
        cause,
      );
    throw ioFailure(relative, cause);
  }
  if (!isInside(root, realPath)) throw outside(relative);
  const stats = await stat(realPath).catch((cause: unknown) => {
    throw ioFailure(relative, cause);
  });
  return { kind: "entry", realPath, isDirectory: stats.isDirectory() };
};

const readEntry = async (root: string, relative: string): Promise<RepositoryFileRead> => {
  const entry = await resolveEntry(root, relative);
  if (entry.kind === "missing") return { state: "missing" };
  if (entry.isDirectory)
    throw fail(relative, `${relative} is a folder.`, "Replace the folder with a file.");
  const handle = await open(entry.realPath, "r").catch((cause: unknown) => {
    throw ioFailure(relative, cause);
  });
  try {
    const stats = await handle.stat();
    if (!stats.isFile())
      throw fail(relative, `${relative} is not a regular file.`, "Replace it with a file.");
    // One byte past the limit shows a file that is too large, also one that grows meanwhile.
    const bytes = await readBoundedFileBytes(handle, MAX_REPOSITORY_FILE_BYTES + 1);
    if (bytes.byteLength > MAX_REPOSITORY_FILE_BYTES)
      throw fail(
        relative,
        `${relative} is larger than ${MAX_REPOSITORY_FILE_BYTES / 1024 / 1024} MiB.`,
        "Make the file smaller.",
      );
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch (cause) {
      throw fail(relative, `${relative} is not UTF-8 text.`, "Save the file as UTF-8.", cause);
    }
    return { state: "file", text, revision: repositoryFileRevisionOf(bytes) };
  } catch (cause) {
    if (cause instanceof RepositoryFileError) throw cause;
    throw ioFailure(relative, cause);
  } finally {
    await handle.close();
  }
};

const fromPromise = <A>(relative: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => (cause instanceof RepositoryFileError ? cause : ioFailure(relative, cause)),
  });

/** A step of a save, which can also find that the file changed. */
const saveStep = <A>(relative: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      cause instanceof RepositoryFileError || cause instanceof RepositoryFileConflictError
        ? cause
        : ioFailure(relative, cause),
  });

const ensureDirectoryInside = async (root: string, relativeDirectory: string) => {
  const entry = await resolveEntry(root, relativeDirectory);
  if (entry.kind === "entry") {
    if (!entry.isDirectory)
      throw fail(
        relativeDirectory,
        `${relativeDirectory} is a file.`,
        "Rename the file so that OpenDucktor can create the folder.",
      );
    return;
  }
  await mkdir(path.join(root, relativeDirectory), { recursive: true });
  const real = await realpath(path.join(root, relativeDirectory));
  if (!isInside(root, real)) throw outside(relativeDirectory);
};

/** Writes `bytes` to a new file next to the target, so a rename or a link can replace it. */
const stageFile = async (root: string, relativePath: string, bytes: Uint8Array) => {
  const directory = path.posix.dirname(relativePath);
  if (directory !== ".") await ensureDirectoryInside(root, directory);
  const target = path.join(root, relativePath);
  const staged = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
  const handle = await open(staged, "wx");
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return { target, staged };
};

/**
 * Replaces the target with the staged file when the target still has `expectedRevision`. A link
 * creates a new file, so it fails when another writer created the file meanwhile.
 */
const replaceIfCurrent = async (
  root: string,
  relativePath: string,
  expectedRevision: string,
  { target, staged }: { target: string; staged: string },
) => {
  const current = await readEntry(root, relativePath);
  const currentRevision = current.state === "missing" ? ABSENT_FILE_REVISION : current.revision;
  if (currentRevision !== expectedRevision)
    throw new RepositoryFileConflictError({ path: relativePath });
  if (expectedRevision === ABSENT_FILE_REVISION) {
    await link(staged, target).catch((cause: unknown) => {
      if (hasErrorCode(cause, "EEXIST"))
        throw new RepositoryFileConflictError({ path: relativePath });
      throw cause;
    });
    return;
  }
  await rename(staged, target);
};

/** Deletes the target when it still has `expectedRevision`. A link goes, and its target stays. */
const removeIfCurrent = async (root: string, relativePath: string, expectedRevision: string) => {
  const current = await readEntry(root, relativePath);
  if (current.state === "missing" || current.revision !== expectedRevision)
    throw new RepositoryFileConflictError({ path: relativePath });
  await unlink(path.join(root, relativePath)).catch((cause: unknown) => {
    if (hasErrorCode(cause, "ENOENT"))
      throw new RepositoryFileConflictError({ path: relativePath });
    throw cause;
  });
};

const openRoot = (repoPath: string) =>
  fromPromise(".", async () => {
    const root = await realpath(repoPath).catch((cause: unknown) => {
      throw fail(
        ".",
        `OpenDucktor cannot open the repository ${repoPath}.`,
        "Check that the repository folder exists, then try again.",
        cause,
      );
    });
    const stats = await stat(root);
    if (!stats.isDirectory())
      throw fail(".", `${repoPath} is not a folder.`, "Choose the repository folder.");
    return root;
  });

type SerialGate = ReturnType<typeof createSerialGate>;

/** The files under the canonical root of one checkout. */
const checkoutFiles = (root: string, saves: SerialGate): CheckoutFiles => ({
  root,
  readFile: (relative) => fromPromise(relative, () => readEntry(root, relative)),
  listFiles: (relativeDirectory, suffix) =>
    fromPromise(relativeDirectory, async () => {
      const entry = await resolveEntry(root, relativeDirectory);
      if (entry.kind === "missing") return [];
      if (!entry.isDirectory)
        throw fail(relativeDirectory, `${relativeDirectory} is not a folder.`, "Make it a folder.");
      const names = await readdir(entry.realPath);
      return names
        .filter((name) => name.endsWith(suffix) && !name.startsWith("."))
        .sort()
        .map((name) => path.posix.join(relativeDirectory, name));
    }),
  publishFile: ({ relativePath, expectedRevision, text }) =>
    Effect.gen(function* () {
      const bytes = new TextEncoder().encode(text);
      if (bytes.byteLength > MAX_REPOSITORY_FILE_BYTES)
        return yield* fail(
          relativePath,
          `${relativePath} would be larger than ${MAX_REPOSITORY_FILE_BYTES / 1024 / 1024} MiB.`,
          "Make the content smaller.",
        );
      const files = yield* saveStep(relativePath, () => stageFile(root, relativePath, bytes));
      const replaced = yield* Effect.exit(
        saves.run(
          files.target,
          saveStep(relativePath, () =>
            replaceIfCurrent(root, relativePath, expectedRevision, files),
          ),
        ),
      );
      // A rename moves the staged file. A link or a failed save leaves it, so it goes here.
      yield* saveStep(relativePath, () =>
        unlink(files.staged).catch((cause: unknown) => {
          if (!hasErrorCode(cause, "ENOENT")) throw cause;
        }),
      );
      yield* replaced;
      return { revision: repositoryFileRevisionOf(bytes) };
    }),
  removeFile: ({ relativePath, expectedRevision }) =>
    saves.run(
      path.join(root, relativePath),
      saveStep(relativePath, () => removeIfCurrent(root, relativePath, expectedRevision)),
    ),
});

export const createRepositoryFilesAdapter = (): MachineRepositoryFilesPort => {
  // Saves and removals of one file run one at a time. Each checks the revision just before it
  // changes the file, so a second change of the same baseline fails instead of undoing the first.
  const saves = createSerialGate();
  return {
    openCheckout: (repoPath) =>
      openRoot(repoPath).pipe(Effect.map((root) => checkoutFiles(root, saves))),
    checkoutAt: (root) => checkoutFiles(root, saves),
    revisionOf: (text) => repositoryFileRevisionOf(new TextEncoder().encode(text)),
  };
};
