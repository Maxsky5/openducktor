import { readdir } from "node:fs/promises";
import path from "node:path";
import { Effect } from "effect";
import { resolveUserPath } from "../../config/openducktor-config-dir";
import { errorMessage, HostOperationError, isPathNotFoundError } from "../../effect/host-errors";

/**
 * The effective worktree base of a workspace before the runner split: its configured base, or
 * `<config-root>/worktrees/<workspaceId>`. The folder of a task is `<base>/<taskId>`.
 */
export const legacyWorktreeBasePath = (
  configRoot: string,
  workspaceId: string,
  worktreeBasePath: string | null | undefined,
): string =>
  worktreeBasePath
    ? resolveUserPath(worktreeBasePath)
    : path.join(configRoot, "worktrees", workspaceId);

/** Reads the entry names of a worktree base. A base that does not exist has no task folder. */
export const readWorktreeBaseEntries = (basePath: string) =>
  Effect.tryPromise({
    try: async (): Promise<ReadonlySet<string>> => {
      try {
        return new Set(await readdir(basePath));
      } catch (cause) {
        if (isPathNotFoundError(cause)) return new Set<string>();
        throw cause;
      }
    },
    catch: (cause) =>
      new HostOperationError({
        operation: "hostDatabase.readWorktreeBase",
        message: `Cannot read the worktree folder ${basePath}. ${errorMessage(cause)} Correct its permissions, then restart OpenDucktor.`,
        cause,
        details: { folderPath: basePath },
      }),
  });
