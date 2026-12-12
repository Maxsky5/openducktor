import type { TaskWorktreeRef } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { missingCheckout } from "../../../domain/workspace-checkout";
import { HostValidationError } from "../../../effect/host-errors";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { TaskWorktreeReadPort } from "../../../ports/task-cleanup-port";
import type { WorkspaceCheckoutRecord } from "../../../ports/workspace-checkouts-port";
import type { WorktreeLocations } from "../worktrees/worktree-locations";

/**
 * Reads the task worktree with the path checks of the machine of the checkout. Returns its folder
 * when it exists, or null. Fails when it is the repository root, or when the workspace has no
 * checkout.
 */
export const existingTaskWorktree = (
  filesystem: Pick<FilesystemPort, "canonicalize" | "exists">,
  input: { workspaceId: string; taskId: string; worktreePath: string; repoPath: string | null },
) =>
  Effect.gen(function* () {
    if (!(yield* filesystem.exists(input.worktreePath))) return null;
    if (input.repoPath === null) return yield* missingCheckout(input.workspaceId);
    const canonicalRepoPath = yield* filesystem.canonicalize(input.repoPath);
    const canonicalWorktreePath = yield* filesystem.canonicalize(input.worktreePath);
    if (canonicalWorktreePath === canonicalRepoPath) {
      return yield* new HostValidationError({
        message: `The worktree path of task ${input.taskId} is the repository root. Change the worktree base path in the repository settings.`,
      });
    }
    return input.worktreePath;
  });

/**
 * Locates the task worktree of a command that reads it, then reads it with
 * `existingTaskWorktree`. `repoPathOf` gives the checkout folder of the check: from the checkout
 * record of the runner, or from the request.
 */
export const locateExistingTaskWorktree = (
  {
    filesystem,
    locations,
  }: {
    filesystem: Pick<FilesystemPort, "canonicalize" | "exists">;
    locations: Pick<WorktreeLocations, "requireTaskWorktree">;
  },
  { workspaceId, taskId }: TaskWorktreeRef,
  repoPathOf: (checkout: WorkspaceCheckoutRecord | null) => string | null,
) =>
  locations.requireTaskWorktree(workspaceId, taskId).pipe(
    Effect.flatMap(({ checkout, worktreePath }) =>
      existingTaskWorktree(filesystem, {
        workspaceId,
        taskId,
        worktreePath,
        repoPath: repoPathOf(checkout),
      }),
    ),
  );

/**
 * Reads the task worktrees of this runner. The runner resolves the folder of the task worktree
 * from its checkout record, then checks it with the path checks of this machine.
 */
export const createLocalTaskWorktreeReads = (
  filesystem: Pick<FilesystemPort, "canonicalize" | "exists">,
  locations: Pick<WorktreeLocations, "requireTaskWorktree">,
): TaskWorktreeReadPort => ({
  readTaskWorktree: (ref) =>
    locateExistingTaskWorktree(
      { filesystem, locations },
      ref,
      (checkout) => checkout?.repoPath ?? null,
    ).pipe(
      Effect.map((worktreePath) =>
        worktreePath === null ? null : { workingDirectory: worktreePath },
      ),
    ),
});
