import { pathStartsWith } from "@openducktor/path-support";
import { Effect } from "effect";
import { missingCheckout } from "../../../domain/workspace-checkout";
import { HostValidationError } from "../../../effect/host-errors";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";

const tryCanonicalizePath = (
  filesystem: Pick<FilesystemPort, "canonicalize">,
  rawPath: string | null | undefined,
) =>
  Effect.gen(function* () {
    const trimmed = rawPath?.trim();
    if (!trimmed) {
      return undefined;
    }
    const result = yield* Effect.result(filesystem.canonicalize(trimmed));
    return result._tag === "Success" ? result.success : undefined;
  });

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
    for (const root of worktreeBases.managedRoots(checkout, canonicalRepoPath)) {
      const canonicalRoot = yield* tryCanonicalizePath(filesystem, root);
      if (canonicalRoot && pathStartsWith(canonicalWorkingDirectory, canonicalRoot)) return;
    }
    return yield* Effect.fail(
      new HostValidationError({
        field: "workingDirectory",
        message: `Agent session workingDirectory must stay inside repository ${repoPath} or its effective worktree base. Received: ${workingDirectory}`,
        details: { repoPath, workingDirectory },
      }),
    );
  });
