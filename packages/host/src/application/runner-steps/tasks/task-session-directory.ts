import { pathStartsWith } from "@openducktor/path-support";
import { Effect } from "effect";
import { missingCheckout } from "../../../domain/workspace-checkout";
import { type HostOperationErrorAggregate, HostValidationError } from "../../../effect/host-errors";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import { canonicalizeWorktreeBasePath } from "../../runtimes/runtime-working-directory";

const canonicalizeRequiredPath = (
  filesystem: Pick<FilesystemPort, "canonicalize">,
  rawPath: string,
  errorMessage: string,
) =>
  Effect.gen(function* () {
    const trimmed = rawPath.trim();
    return yield* filesystem.canonicalize(trimmed).pipe(
      Effect.mapError(
        (error) =>
          new HostValidationError({
            field: "path",
            message: `${errorMessage}: ${trimmed}`,
            cause: error,
            details: { path: trimmed },
          }),
      ),
    );
  });

/**
 * Checks that the working directory of a task session is inside the checkout of its workspace on
 * this runner, or inside one of the managed worktree roots of the workspace.
 */
export const validateTaskSessionDirectory = (
  {
    checkouts,
    filesystem,
    worktreeBases,
  }: {
    checkouts: Pick<RunnerWorkspaceCheckoutsPort, "read">;
    filesystem: Pick<FilesystemPort, "canonicalize">;
    worktreeBases: Pick<WorktreeBasesPort, "managedRoots">;
  },
  { workspaceId, workingDirectory }: { workspaceId: string; workingDirectory: string },
) =>
  Effect.gen(function* () {
    const checkout = yield* checkouts.read(workspaceId);
    if (checkout === null) return yield* missingCheckout(workspaceId);
    const { repoPath } = checkout;
    const canonicalRepoPath = yield* canonicalizeRequiredPath(
      filesystem,
      repoPath,
      "Repository path for agent session validation must exist and be accessible",
    );
    const canonicalWorkingDirectory = yield* canonicalizeRequiredPath(
      filesystem,
      workingDirectory,
      "Agent session workingDirectory must exist and be accessible",
    );
    if (pathStartsWith(canonicalWorkingDirectory, canonicalRepoPath)) {
      return;
    }
    let rootError: HostOperationErrorAggregate | null = null;
    for (const root of worktreeBases.managedRoots(checkout, canonicalRepoPath)) {
      const read = yield* Effect.result(canonicalizeWorktreeBasePath(filesystem, root));
      if (read._tag === "Failure") rootError ??= read.failure;
      else if (read.success && pathStartsWith(canonicalWorkingDirectory, read.success)) return;
    }
    // The session can be in another managed root, so an unreadable root fails only at the end.
    if (rootError) return yield* Effect.fail(rootError);
    return yield* Effect.fail(
      new HostValidationError({
        field: "workingDirectory",
        message: `Agent session workingDirectory must stay inside repository ${repoPath} or its effective worktree base. Received: ${workingDirectory}`,
        details: { repoPath, workingDirectory },
      }),
    );
  });
