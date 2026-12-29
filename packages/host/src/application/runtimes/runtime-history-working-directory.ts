import { Effect } from "effect";
import { hasNestedNodeErrorCode, HostValidationError } from "../../effect/host-errors";
import type { MachineWorktreeFilePort } from "../../ports/worktree-file-port";
import type { RepoConfig } from "@openducktor/contracts";
import { requireCheckout } from "../../domain/workspace-checkout";
import {
  requireRuntimeWorkingDirectory,
  type RuntimeWorkingDirectoryDependencies,
  type RuntimeWorkingDirectoryInput,
} from "./runtime-working-directory";

export type RuntimeHistoryWorkingDirectoryDependencies = RuntimeWorkingDirectoryDependencies & {
  worktreeFiles: Pick<MachineWorktreeFilePort, "resolvePathWithinRoot">;
};

export const requireManagedHistoryDirectory = (
  dependencies: Omit<RuntimeHistoryWorkingDirectoryDependencies, "gitPort">,
  input: RuntimeWorkingDirectoryInput,
) =>
  dependencies.workspaceSettingsService
    .getLocalRepoConfig(input.workspaceId)
    .pipe(
      Effect.flatMap((repoConfig) =>
        requireManagedHistoryDirectoryOf(dependencies, repoConfig, input),
      ),
    );

/**
 * Requires a recorded session directory to sit under the managed worktree roots of the checkout of
 * `repoConfig`, without a symlink.
 */
export const requireManagedHistoryDirectoryOf = (
  dependencies: Pick<
    RuntimeHistoryWorkingDirectoryDependencies,
    "filesystem" | "worktreeBases" | "worktreeFiles"
  >,
  repoConfig: Pick<RepoConfig, "workspaceId" | "checkouts">,
  input: RuntimeWorkingDirectoryInput,
) =>
  Effect.gen(function* () {
    const checkout = yield* requireCheckout(repoConfig);
    const canonicalRepoPath = yield* dependencies.filesystem.canonicalize(checkout.repoPath);
    for (const root of dependencies.worktreeBases.managedRoots(
      { workspaceId: repoConfig.workspaceId, worktreeBasePath: checkout.worktreeBasePath },
      canonicalRepoPath,
    )) {
      const resolved = yield* dependencies.worktreeFiles.resolvePathWithinRoot(
        root,
        input.workingDirectory,
      );
      if (resolved.kind === "descendant" && !resolved.isSymlink) return;
    }
    return yield* new HostValidationError({
      field: "workingDirectory",
      message:
        "The recorded session directory is outside the managed worktrees. Select a session recorded for this workspace.",
      details: input,
    });
  });

/**
 * Requires a recorded session directory to belong to the workspace of `workspaceId`. A removed
 * worktree still qualifies when it sits under the managed worktree roots.
 */
export const requireRecordedSessionDirectory = (
  dependencies: RuntimeHistoryWorkingDirectoryDependencies,
  input: RuntimeWorkingDirectoryInput,
) =>
  requireRuntimeWorkingDirectory(dependencies, input).pipe(
    Effect.catchTag("HostOperationError", (cause) =>
      hasNestedNodeErrorCode(cause, "ENOENT")
        ? requireManagedHistoryDirectory(dependencies, input)
        : Effect.fail(cause),
    ),
  );
