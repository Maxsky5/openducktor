import { resolveWorktreeRemovalPath } from "./worktree-removal-path";
import { prepareWorktreeAliasRemoval } from "./worktree-alias-removal";
import path from "node:path";
import { copyPathProblem } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  errorMessage,
  hasNestedNodeErrorCode,
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
  toHostOperationError,
} from "../../effect/host-errors";
import type { MachineWorktreeFilePort, WorktreeFileError } from "../../ports/worktree-file-port";
import { existingStat } from "./existing-stat";
import { hasErrorCode } from "./filesystem-error-code";
import { isHeldPathError, retryWhilePathIsHeld } from "./held-path-retry";
import { ensureCopiedLinkStaysInWorktree, validateSourceTree } from "./worktree-copy-checks";
import { copyFolder } from "./worktree-folder-copy";
import { countLeftoverFiles } from "./worktree-leftover-files";
import { plainFiles } from "./plain-files";
import { isStrictPathDescendant } from "../../infrastructure/path-containment";

const resolvePathThroughExistingAncestor = (
  inputPath: string,
  missingSegments: string[] = [],
): Promise<string> => {
  const absolutePath = path.resolve(inputPath);
  return plainFiles.realpath(absolutePath).then(
    (canonicalAncestor) => path.join(canonicalAncestor, ...missingSegments),
    (cause: unknown) => {
      if (!hasErrorCode(cause, "ENOENT")) {
        throw cause;
      }
      const parentPath = path.dirname(absolutePath);
      if (parentPath === absolutePath) {
        throw cause;
      }
      return resolvePathThroughExistingAncestor(parentPath, [
        path.basename(absolutePath),
        ...missingSegments,
      ]);
    },
  );
};
const pathUsesSymlinkedComponent = async (
  trustedRoot: string,
  candidate: string,
): Promise<boolean> => {
  const absoluteRoot = path.resolve(trustedRoot);
  const absoluteCandidate = path.resolve(candidate);
  if (absoluteCandidate === absoluteRoot) {
    return false;
  }
  const scanRoot = isStrictPathDescendant(absoluteRoot, absoluteCandidate)
    ? absoluteRoot
    : path.dirname(absoluteCandidate);
  const relativeCandidate = path.relative(scanRoot, absoluteCandidate);
  let current = scanRoot;
  for (const component of relativeCandidate.split(path.sep)) {
    current = path.join(current, component);
    const stats = await existingStat(current);
    if (!stats) {
      return false;
    }
    if (stats.isSymbolicLink()) {
      return true;
    }
  }
  return false;
};
const normalizeForComparison = (inputPath: string) =>
  Effect.tryPromise({
    try: () =>
      plainFiles.realpath(inputPath).catch((cause: unknown) => {
        if (hasErrorCode(cause, "ENOENT")) return path.resolve(inputPath);
        throw cause;
      }),
    catch: (cause) =>
      new HostOperationError({
        operation: "worktreeFile.normalizeForComparison",
        message: `Failed resolving path ${inputPath}: ${errorMessage(cause)}`,
        cause,
        details: { path: inputPath },
      }),
  });
/** Checks a configured copy path with the rule of the shared settings file. */
const ensureRelativeCopyPath = (
  relativePath: string,
): Effect.Effect<string, HostValidationErrorAggregate> => {
  const problem = copyPathProblem(relativePath);
  return problem === null
    ? Effect.succeed(path.normalize(relativePath))
    : Effect.fail(
        new HostValidationError({
          field: "relativePath",
          message: `Configured worktree copy path "${relativePath}" is invalid. ${problem}`,
          details: { relativePath },
        }),
      );
};
const ensureNoSymlinkedDestinationComponents = (
  worktreePath: string,
  relativePath: string,
): Effect.Effect<void, WorktreeFileError> =>
  Effect.gen(function* () {
    const components = relativePath.split(path.sep);
    let current = worktreePath;
    for (const component of components.slice(0, -1)) {
      current = path.join(current, component);
      const stats = yield* Effect.tryPromise({
        try: () => existingStat(current),
        catch: (cause) =>
          toHostOperationError(cause, "worktreeFile.lstatDestinationComponent", { path: current }),
      });
      if (!stats) {
        return;
      }
      if (stats.isSymbolicLink()) {
        return yield* Effect.fail(
          new HostValidationError({
            field: "relativePath",
            message: `Configured worktree copy destination cannot use symlinked path components: ${relativePath}`,
            details: { worktreePath, relativePath, componentPath: current },
          }),
        );
      }
    }
  });
const copyPath = (
  repoPath: string,
  worktreePath: string,
  relativePath: string,
  links: string[],
): Effect.Effect<void, WorktreeFileError> =>
  Effect.gen(function* () {
    const sourcePath = path.join(repoPath, relativePath);
    const destinationPath = path.join(worktreePath, relativePath);
    const stats = yield* Effect.tryPromise({
      try: () => plainFiles.lstat(sourcePath),
      catch: (cause) =>
        new HostOperationError({
          operation: "worktreeFile.lstatCopySource",
          message: `Configured worktree copy source is unavailable: ${sourcePath}`,
          cause,
          details: { sourcePath },
        }),
    });
    yield* validateSourceTree(repoPath, sourcePath, relativePath, links);
    yield* ensureNoSymlinkedDestinationComponents(worktreePath, relativePath);
    if (stats.isDirectory()) {
      yield* copyFolder(sourcePath, destinationPath);
      return;
    }
    yield* Effect.tryPromise({
      try: () => plainFiles.mkdir(path.dirname(destinationPath), { recursive: true }),
      catch: (cause) =>
        toHostOperationError(cause, "worktreeFile.ensureDestinationDirectory", {
          destinationPath,
        }),
    }).pipe(Effect.asVoid);
    if (stats.isSymbolicLink()) {
      yield* Effect.tryPromise({
        try: () => plainFiles.rm(destinationPath, { force: true, recursive: true }),
        catch: (cause) =>
          toHostOperationError(cause, "worktreeFile.removeExistingSymlinkDestination", {
            destinationPath,
          }),
      });
      const linkTarget = yield* Effect.tryPromise({
        try: () => plainFiles.readlink(sourcePath),
        catch: (cause) =>
          toHostOperationError(cause, "worktreeFile.readCopySymlink", { sourcePath }),
      });
      yield* Effect.tryPromise({
        try: () => plainFiles.symlink(linkTarget, destinationPath),
        catch: (cause) =>
          toHostOperationError(cause, "worktreeFile.createSymlink", {
            sourcePath,
            destinationPath,
          }),
      });
      return;
    }
    if (!stats.isFile()) {
      return yield* Effect.fail(
        new HostValidationError({
          field: "relativePath",
          message: `Configured worktree copy source is not a file or directory: ${sourcePath}`,
          details: { sourcePath, relativePath },
        }),
      );
    }
    yield* Effect.tryPromise({
      try: () =>
        plainFiles.cp(sourcePath, destinationPath, {
          dereference: false,
          errorOnExist: false,
          force: true,
          preserveTimestamps: true,
        }),
      catch: (cause) =>
        toHostOperationError(cause, "worktreeFile.copyFile", { sourcePath, destinationPath }),
    });
  });
/** Resolves a configured worktree path against the repository. It reads no file. */
const resolveWorktreePath: MachineWorktreeFilePort["resolveWorktreePath"] = (
  repoPath,
  worktreePath,
) => (path.isAbsolute(worktreePath) ? worktreePath : path.join(repoPath, worktreePath));

const formatHeldPathError = (
  inputPath: string,
  error: HostOperationErrorAggregate,
): HostOperationErrorAggregate => {
  const detail = error.message.trim();
  return new HostOperationError({
    operation: "worktreeFile.removePathIfPresent",
    message: `another program is using files in this folder${detail ? ` (${detail})` : ""}. Close any program using this folder, then try again.`,
    cause: error.cause ?? error,
    details: { path: inputPath },
  });
};

export const createWorktreeFileAdapter = (): MachineWorktreeFilePort => ({
  prepareWorktreeAliasRemoval,
  resolveWorktreeRemovalPath,
  ensureDirectory(inputPath) {
    return Effect.tryPromise({
      try: () => plainFiles.mkdir(inputPath, { recursive: true }),
      catch: (cause) =>
        toHostOperationError(cause, "worktreeFile.ensureDirectory", { path: inputPath }),
    }).pipe(Effect.asVoid);
  },
  copyConfiguredPaths(repoPath, worktreePath, relativePaths) {
    return Effect.gen(function* () {
      const worktreeRoot = yield* Effect.tryPromise({
        try: () => plainFiles.realpath(worktreePath),
        catch: (cause) =>
          new HostOperationError({
            operation: "worktreeFile.resolveWorktreePathForCopy",
            message: `Failed resolving worktree path before copying configured paths: ${worktreePath}`,
            details: { worktreePath },
            cause,
          }),
      });
      const repoRoot = yield* Effect.tryPromise({
        try: () => plainFiles.realpath(repoPath),
        catch: (cause) =>
          new HostOperationError({
            operation: "worktreeFile.resolveRepoPathForCopy",
            message: `Failed resolving repository path before copying configured paths: ${repoPath}`,
            details: { repoPath },
            cause,
          }),
      });
      const links: string[] = [];
      for (const relativePath of relativePaths) {
        const normalizedRelativePath = yield* ensureRelativeCopyPath(relativePath);
        yield* copyPath(repoRoot, worktreeRoot, normalizedRelativePath, links);
      }
      // A link can point to a file that a later copy path adds, so the check runs after all copies.
      for (const link of links) yield* ensureCopiedLinkStaysInWorktree(worktreeRoot, link);
    });
  },
  countLeftoverFiles(directory) {
    return Effect.tryPromise({
      try: () => countLeftoverFiles(directory),
      catch: (cause) =>
        toHostOperationError(cause, "worktreeFile.countLeftoverFiles", { path: directory }),
    });
  },
  removePathIfPresent(inputPath) {
    const removal = Effect.tryPromise({
      try: () => plainFiles.rm(inputPath, { force: true, recursive: true }),
      catch: (cause) =>
        toHostOperationError(cause, "worktreeFile.removePathIfPresent", { path: inputPath }),
    });
    const isWindows = process.platform === "win32";
    // On other platforms, EPERM and ENOTEMPTY report permanent permission or directory failures.
    const settled = isWindows ? retryWhilePathIsHeld(removal) : removal;
    return settled.pipe(
      Effect.mapError((error) => {
        const isBusy = isWindows ? isHeldPathError(error) : hasNestedNodeErrorCode(error, "EBUSY");
        return isBusy ? formatHeldPathError(inputPath, error) : error;
      }),
    );
  },
  resolveWorktreePath,
  resolvePathWithinRoot(root, candidate) {
    return Effect.tryPromise({
      try: async () => {
        const absoluteCandidate = path.resolve(candidate);
        const [canonicalRoot, canonicalCandidate, canonicalCandidateParent, isSymlink] =
          await Promise.all([
            resolvePathThroughExistingAncestor(root),
            resolvePathThroughExistingAncestor(absoluteCandidate),
            resolvePathThroughExistingAncestor(path.dirname(absoluteCandidate)),
            pathUsesSymlinkedComponent(root, absoluteCandidate),
          ]);
        const cleanupPath = path.join(canonicalCandidateParent, path.basename(absoluteCandidate));
        const isDescendant =
          isStrictPathDescendant(canonicalRoot, canonicalCandidate) &&
          isStrictPathDescendant(canonicalRoot, cleanupPath);
        return {
          canonicalPath: canonicalCandidate,
          cleanupPath,
          isSymlink,
          kind: isDescendant ? ("descendant" as const) : ("outside" as const),
        };
      },
      catch: (cause) =>
        toHostOperationError(cause, "worktreeFile.resolvePathWithinRoot", {
          root,
          candidate,
        }),
    });
  },
  pathIsWithinRoot(root, candidate) {
    return Effect.gen(function* () {
      const normalizedRoot = yield* normalizeForComparison(root);
      const normalizedCandidate = yield* normalizeForComparison(candidate);
      return (
        normalizedCandidate === normalizedRoot ||
        normalizedCandidate.startsWith(`${normalizedRoot}${path.sep}`)
      );
    });
  },
});
