import type { Effect } from "effect";
import {
  HostOperationError,
  HostValidationError,
  type ErrorOf,
  type HostOperationErrorAggregate,
} from "../effect/host-errors";

export const WORKTREE_FILE_ERRORS = [HostOperationError, HostValidationError] as const;
export type WorktreeFileError = ErrorOf<typeof WORKTREE_FILE_ERRORS>;

export type ResolvedPathWithinRoot =
  | { canonicalPath: string; cleanupPath: string; isSymlink: boolean; kind: "descendant" }
  | { canonicalPath: string; cleanupPath: string; isSymlink: boolean; kind: "outside" };

type PreparedWorktreeAliasRemoval = {
  remove: Effect.Effect<void, WorktreeFileError>;
};

/**
 * The worktree file port of the machine of a checkout. The runner has all of it. Some methods run
 * only inside the coarse runner operations, so the server port (`WorktreeFilePort`) has none of
 * them.
 */
export type MachineWorktreeFilePort = {
  resolveWorktreeRemovalPath(path: string): Effect.Effect<string, HostOperationErrorAggregate>;
  prepareWorktreeAliasRemoval(
    aliasPath: string,
    canonicalWorktreePath: string,
  ): Effect.Effect<PreparedWorktreeAliasRemoval, WorktreeFileError>;
  ensureDirectory(path: string): Effect.Effect<void, HostOperationErrorAggregate>;
  copyConfiguredPaths(
    repoPath: string,
    worktreePath: string,
    relativePaths: string[],
  ): Effect.Effect<void, WorktreeFileError>;
  /**
   * Counts the files in a folder that Git no longer tracks, up to `LEFTOVER_FILE_COUNT_LIMIT`.
   * Null when the folder is a checkout.
   */
  countLeftoverFiles(directory: string): Effect.Effect<number | null, HostOperationErrorAggregate>;
  removePathIfPresent(path: string): Effect.Effect<void, HostOperationErrorAggregate>;
  resolveWorktreePath(repoPath: string, worktreePath: string): string;
  resolvePathWithinRoot(
    root: string,
    candidate: string,
  ): Effect.Effect<ResolvedPathWithinRoot, HostOperationErrorAggregate>;
  pathIsWithinRoot(root: string, candidate: string): Effect.Effect<boolean, WorktreeFileError>;
};

/** The worktree file port that the server calls. Each method is one runner operation. */
export type WorktreeFilePort = Pick<MachineWorktreeFilePort, "resolveWorktreeRemovalPath">;
