import path from "node:path";
import { Effect } from "effect";
import { toHostOperationError } from "../../effect/host-errors";
import type { WorktreeFileError } from "../../ports/worktree-file-port";
import { hasErrorCode } from "./filesystem-error-code";
import { plainFiles } from "./plain-files";

/**
 * The folders that the host copies at the same time. Node runs the file calls of the host in four
 * threads, so three slow copies leave one thread for the other file calls.
 */
const FOLDERS_AT_ONCE = 3;
const copyOptions = {
  dereference: false,
  errorOnExist: false,
  force: true,
  preserveTimestamps: true,
  recursive: true,
  verbatimSymlinks: true,
};

type Entry = { source: string; destination: string };
/** What the copy does after it copied the files of all folders. */
type Remaining = {
  links: Entry[];
  /** The folders that the copy created, with the mode of their source. */
  createdFolders: { destination: string; mode: number }[];
};

/** Copies a file into a folder that this copy created, so there is no file to replace. */
const copyNewFile = async (source: string, destination: string) => {
  const stats = await plainFiles.lstat(source);
  if (!stats.isFile()) {
    // `cp` copies the entry, or fails for a type such as a socket and names the entry.
    await plainFiles.cp(source, destination, copyOptions);
    return;
  }
  const { mode } = stats;
  await plainFiles.copyFile(source, destination);
  // `copyFile` copies the mode, but the write clears a set-user-ID bit, and Windows sets no times on
  // a read-only file.
  const needsMode = (mode & 0o200) === 0 || (mode & 0o7000) !== 0;
  if (needsMode) await plainFiles.chmod(destination, mode | 0o200);
  // The copy reads the source, which can change its access time.
  const { atime, mtime } = await plainFiles.stat(source);
  await plainFiles.utimes(destination, atime, mtime);
  if (needsMode) await plainFiles.chmod(destination, mode);
};

/**
 * Copies a link after all folders. Windows needs the type of a new link. The target can be another
 * link that the worktree does not have yet, so the type comes from the source.
 */
const copyLink = async ({ source, destination }: Entry) => {
  const type = (await plainFiles.stat(source)).isDirectory() ? "dir" : "file";
  try {
    await plainFiles.symlink(await plainFiles.readlink(source), destination, type);
  } catch (cause) {
    if (!hasErrorCode(cause, "EEXIST")) throw cause;
    // `cp` replaces a link of the worktree, or fails when the entry has another type.
    await plainFiles.cp(source, destination, copyOptions);
  }
};

/**
 * Copies the files of one folder, one after the other, and returns its folders. An abort stops the
 * copy before the next file.
 */
const copyFolderFiles = async (
  { source, destination }: Entry,
  remaining: Remaining,
  signal: AbortSignal,
): Promise<Entry[]> => {
  const files: Entry[] = [];
  const folders: Entry[] = [];
  const links: Entry[] = [];
  for (const entry of await plainFiles.readdir(source, { withFileTypes: true })) {
    const kind = entry.isDirectory() ? folders : entry.isSymbolicLink() ? links : files;
    kind.push({
      source: path.join(source, entry.name),
      destination: path.join(destination, entry.name),
    });
  }
  for (const link of links) remaining.links.push(link);
  const existing = await plainFiles.lstat(destination).catch((cause: unknown) => {
    if (hasErrorCode(cause, "ENOENT")) return null;
    throw cause;
  });
  if (existing !== null) {
    // `cp` replaces the files of the worktree, or fails when an entry has another type.
    const later = new Set([...folders, ...links].map((entry) => entry.source));
    await plainFiles.cp(source, destination, {
      ...copyOptions,
      filter: (entryPath) => {
        signal.throwIfAborted();
        return !later.has(entryPath);
      },
    });
    return folders;
  }
  const { mode } = await plainFiles.lstat(source);
  // Other users get no more access during the copy than the source gives them.
  await plainFiles.mkdir(destination, { mode: (mode & 0o777) | 0o700 });
  remaining.createdFolders.push({ destination, mode });
  for (const file of files) {
    signal.throwIfAborted();
    await copyNewFile(file.source, file.destination);
  }
  return folders;
};

/**
 * Copies a folder into a worktree with the same result as one recursive `cp`, but copies several
 * folders at once. A file or link of the source replaces the same path in the worktree.
 */
export const copyFolder = (
  source: string,
  destination: string,
): Effect.Effect<void, WorktreeFileError> => {
  // An interruption waits for the running file call, so nothing writes while the caller rolls back.
  const attempt = <Result>(run: (signal: AbortSignal) => Promise<Result>) =>
    Effect.suspend(() => {
      let running: Promise<Result> | undefined;
      return Effect.tryPromise({
        try: (signal) => (running = run(signal)),
        catch: (cause) =>
          toHostOperationError(cause, "worktreeFile.copyDirectory", {
            sourcePath: source,
            destinationPath: destination,
          }),
      }).pipe(Effect.onInterrupt(() => Effect.promise(() => Promise.allSettled([running]))));
    });
  return Effect.gen(function* () {
    yield* attempt(() => plainFiles.mkdir(path.dirname(destination), { recursive: true }));
    const remaining: Remaining = { links: [], createdFolders: [] };
    let level: Entry[] = [{ source, destination }];
    while (level.length > 0) {
      const next = yield* Effect.forEach(
        level,
        (folder) => attempt((signal) => copyFolderFiles(folder, remaining, signal)),
        { concurrency: FOLDERS_AT_ONCE },
      );
      level = next.flat();
    }
    yield* Effect.forEach(remaining.links, (link) => attempt(() => copyLink(link)), {
      concurrency: FOLDERS_AT_ONCE,
      discard: true,
    });
    // A folder can be read-only, so it gets its mode after its content.
    for (const folder of remaining.createdFolders.reverse())
      yield* attempt(() => plainFiles.chmod(folder.destination, folder.mode));
  });
};
