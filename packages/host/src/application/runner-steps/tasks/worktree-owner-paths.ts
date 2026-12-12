import { Effect } from "effect";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { WorktreeOwnerPathsPort } from "../../../ports/task-cleanup-port";
import type { WorktreeFilePort } from "../../../ports/worktree-file-port";
import type { WorktreeLocations } from "../worktrees/worktree-locations";

const PATH_READ_CONCURRENCY = 8;

/**
 * Resolves the paths of one worktree owner read on this machine, so a symbolic link and its real
 * path match. The runner resolves the task worktree of each task of `taskWorktrees` from its
 * checkout record, and resolves it as an owner path.
 */
export const createWorktreeOwnerPaths = ({
  worktreeFiles,
  filesystem,
  locations,
}: {
  worktreeFiles: Pick<WorktreeFilePort, "resolveWorktreeRemovalPath">;
  filesystem: Pick<FilesystemPort, "exists">;
  locations: Pick<WorktreeLocations, "taskWorktrees">;
}): WorktreeOwnerPathsPort => ({
  resolveOwnerPaths: ({ sourcePaths, ownerPaths, taskWorktrees, missingSources }) =>
    Effect.gen(function* () {
      const located = yield* locations.taskWorktrees(taskWorktrees);
      const sources =
        missingSources === "drop"
          ? yield* Effect.filter(sourcePaths, (path) => filesystem.exists(path), {
              concurrency: PATH_READ_CONCURRENCY,
            })
          : sourcePaths;
      const resolve = (path: string) => worktreeFiles.resolveWorktreeRemovalPath(path);
      const [resolvedSources, resolvedOwners] = yield* Effect.all([
        Effect.forEach(sources, resolve, { concurrency: PATH_READ_CONCURRENCY }),
        Effect.forEach(
          [...new Set([...ownerPaths, ...located.map(({ worktreePath }) => worktreePath)])],
          (path) =>
            resolve(path).pipe(Effect.map((resolved): [string, string] => [path, resolved])),
          { concurrency: PATH_READ_CONCURRENCY },
        ),
      ]);
      return { sourcePaths: resolvedSources, ownerPaths: resolvedOwners, taskWorktrees: located };
    }),
});
