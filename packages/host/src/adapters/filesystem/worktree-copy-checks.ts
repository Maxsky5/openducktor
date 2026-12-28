import path from "node:path";
import { pathStartsWith } from "@openducktor/path-support";
import { Effect } from "effect";
import {
  HostOperationError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { WorktreeFileError } from "../../ports/worktree-file-port";
import { hasErrorCode } from "./filesystem-error-code";
import { plainFiles } from "./plain-files";

const isMetadataName = (name: string): boolean => name.toLowerCase() === ".git";
/** True when a path inside the repository enters Git metadata, such as a nested checkout. */
const entersMetadata = (repoPath: string, candidatePath: string): boolean =>
  path.relative(repoPath, candidatePath).split(path.sep).some(isMetadataName);
const metadataCopyError = (repoPath: string, sourcePath: string, original: string) =>
  new HostValidationError({
    field: "relativePath",
    message: `Configured worktree copy cannot include Git metadata: ${original}. Copy the files around the .git folder instead.`,
    details: { repoPath, sourcePath, original },
  });
/**
 * Fails when a copied entry resolves outside `root` or into Git metadata. The check follows every
 * link, also a linked ancestor. `root` must be canonical.
 */
const ensureCanonicalCopyPath = (
  root: string,
  entryPath: string,
  original: string,
  role: "source" | "destination",
): Effect.Effect<void, WorktreeFileError> =>
  Effect.gen(function* () {
    const canonical = yield* Effect.tryPromise({
      try: () => plainFiles.realpath(entryPath),
      catch: (cause) =>
        hasErrorCode(cause, "ENOENT")
          ? new HostValidationError({
              field: "relativePath",
              message: `Configured worktree copy ${role} has a link to a missing file: ${original}. Copy the link target too, or remove the link.`,
              details: { root, entryPath, original, role },
            })
          : toHostOperationError(cause, "worktreeFile.resolveCopyPath", { path: entryPath }),
    });
    if (!pathStartsWith(canonical, root))
      return yield* Effect.fail(
        new HostValidationError({
          field: role,
          message: `Configured worktree copy ${role} escapes its root: ${original}`,
          details: { root, entryPath, canonical, original, role },
        }),
      );
    if (entersMetadata(root, canonical))
      return yield* Effect.fail(metadataCopyError(root, entryPath, original));
  });
/**
 * Checks the entries of a folder that passed the check. An entry that is no link has the canonical
 * path of its folder plus its name, so only a link needs a read of its canonical path.
 */
const validateFolderEntries = (
  repoRoot: string,
  folderPath: string,
  original: string,
  links: string[],
): Effect.Effect<void, WorktreeFileError> =>
  Effect.gen(function* () {
    const entries = yield* Effect.tryPromise({
      try: () => plainFiles.readdir(folderPath, { withFileTypes: true }),
      catch: (cause) =>
        toHostOperationError(cause, "worktreeFile.readSourceDirectory", { path: folderPath }),
    });
    for (const entry of entries) {
      const entryPath = path.join(folderPath, entry.name);
      const entryOriginal = `${original}/${entry.name}`;
      if (isMetadataName(entry.name))
        return yield* Effect.fail(metadataCopyError(repoRoot, entryPath, entryOriginal));
      if (entry.isFile()) continue;
      yield* entry.isDirectory()
        ? validateFolderEntries(repoRoot, entryPath, entryOriginal, links)
        : validateSourceTree(repoRoot, entryPath, entryOriginal, links);
    }
  });
/** Checks each entry of a copy source and adds the relative path of each link to `links`. */
export const validateSourceTree = (
  repoRoot: string,
  sourcePath: string,
  original: string,
  links: string[],
): Effect.Effect<void, WorktreeFileError> =>
  Effect.gen(function* () {
    if (entersMetadata(repoRoot, sourcePath))
      return yield* Effect.fail(metadataCopyError(repoRoot, sourcePath, original));
    yield* ensureCanonicalCopyPath(repoRoot, sourcePath, original, "source");
    const stats = yield* Effect.tryPromise({
      try: () => plainFiles.lstat(sourcePath),
      catch: (cause) =>
        toHostOperationError(cause, "worktreeFile.lstatSource", {
          path: sourcePath,
        }),
    }).pipe(
      Effect.mapError(
        (error) =>
          new HostOperationError({
            operation: "worktreeFile.lstatSource",
            message: `Configured worktree copy source is unavailable: ${sourcePath}`,
            cause: error,
            details: { sourcePath },
          }),
      ),
    );
    if (stats.isSymbolicLink()) {
      links.push(original);
      return;
    }
    if (stats.isDirectory()) yield* validateFolderEntries(repoRoot, sourcePath, original, links);
  });
/**
 * Removes a copied link that does not resolve inside the worktree, then fails. A link copies its
 * text, so it can point into the registered checkout or into Git metadata from the worktree.
 */
export const ensureCopiedLinkStaysInWorktree = (worktreeRoot: string, link: string) => {
  const linkPath = path.join(worktreeRoot, link);
  return ensureCanonicalCopyPath(worktreeRoot, linkPath, link, "destination").pipe(
    Effect.catch((error) =>
      Effect.tryPromise({
        try: () => plainFiles.rm(linkPath, { force: true }),
        catch: (cause) =>
          toHostOperationError(cause, "worktreeFile.removeUnsafeCopiedLink", { path: linkPath }),
      }).pipe(Effect.andThen(Effect.fail(error))),
    ),
  );
};
