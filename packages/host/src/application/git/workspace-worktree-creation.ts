import { gitWorktreeSummarySchema, type RepoConfig } from "@openducktor/contracts";
import { Effect } from "effect";
import { requireCheckout } from "../../domain/workspace-checkout";
import { errorMessage, HostOperationError, HostValidationError } from "../../effect/host-errors";
import type { MachineCheckoutReadPort } from "../../ports/checkout-read-port";
import type { MachineGitPort } from "../../ports/git-port";
import type { MachineWorktreeFilePort } from "../../ports/worktree-file-port";
import {
  readRepoSettingsOf,
  readSavedCheckout,
  requireShared,
  type RepoSettingsSources,
  type SavedRepoConfigSource,
} from "../workspaces/shared-repo-settings-reads";
import { type GitCreateWorktreeInput, validateWorktreePathSegments } from "./git-service-inputs";

/** The ports of a worktree creation on the runner of the checkout. */
type WorkspaceWorktreeCreationPorts = {
  git: Pick<MachineGitPort, "createWorktree" | "deleteLocalBranch" | "removeWorktree">;
  checkoutReads: Pick<MachineCheckoutReadPort, "resolveGitDirectory">;
  worktreeFiles: Pick<MachineWorktreeFilePort, "copyConfiguredPaths">;
  /** The settings file of the checkout and its trust, for the copy paths of a trusted checkout. */
  settings: RepoSettingsSources;
  /** The saved workspace, which the server reads, with the checkout of the runner. */
  repoConfigs: SavedRepoConfigSource;
};

const cleanupFailedCreatedWorktree = (
  git: WorkspaceWorktreeCreationPorts["git"],
  repoPath: string,
  worktreePath: string,
  branch: string,
  deleteBranch: boolean,
) =>
  Effect.gen(function* () {
    const cleanupErrors: string[] = [];
    yield* git.removeWorktree(repoPath, worktreePath, true).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          cleanupErrors.push(`Also failed to remove worktree: ${String(error)}`);
        }),
      ),
    );
    if (deleteBranch) {
      yield* git.deleteLocalBranch(repoPath, branch, true).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            cleanupErrors.push(`Also failed to delete created branch ${branch}: ${String(error)}`);
          }),
        ),
      );
    }
    return cleanupErrors.length > 0 ? `\n${cleanupErrors.join("\n")}` : "";
  });

/**
 * Creates a worktree in the checkout of the saved workspace `saved`, and copies the configured
 * paths into it. A failed copy removes the new worktree.
 */
const createWorkspaceWorktree = (
  { git, checkoutReads, worktreeFiles, settings }: WorkspaceWorktreeCreationPorts,
  input: {
    saved: RepoConfig;
    machine: import("../../ports/workspace-checkouts-port").CheckoutInventory | null;
    worktreePath: string;
    branch: string;
    createBranch: boolean;
  },
) =>
  Effect.gen(function* () {
    const { saved, worktreePath, branch, createBranch } = input;
    const canonicalRepoPath = yield* checkoutReads.resolveGitDirectory({
      repoPath: (yield* requireCheckout(saved)).repoPath,
    });
    const repoConfig = yield* requireShared(
      yield* readRepoSettingsOf(settings, saved, input.machine),
      ["worktreeCopyPaths"],
    );
    yield* git.createWorktree(canonicalRepoPath, worktreePath, branch, createBranch);
    yield* worktreeFiles
      .copyConfiguredPaths(canonicalRepoPath, worktreePath, repoConfig.worktreeCopyPaths)
      .pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const cleanupError = yield* cleanupFailedCreatedWorktree(
              git,
              canonicalRepoPath,
              worktreePath,
              branch,
              createBranch,
            );
            return yield* Effect.fail(
              new HostOperationError({
                operation: "git.create_worktree.copy_configured_paths",
                message: `Configured worktree copy failed: ${String(error)}${cleanupError}`,
                cause: error,
              }),
            );
          }),
        ),
      );
  });

/** Runs `git_create_worktree` on the runner of the checkout. */
export const createGitWorktreeCreationService = (ports: WorkspaceWorktreeCreationPorts) => ({
  createWorktree: (input: GitCreateWorktreeInput) =>
    Effect.gen(function* () {
      const { workspaceId, worktreePath, branch, createBranch } = input;
      yield* validateWorktreePathSegments(worktreePath);
      const { config: saved, machine } = yield* readSavedCheckout(ports.repoConfigs, workspaceId);
      yield* createWorkspaceWorktree(ports, { saved, machine, worktreePath, branch, createBranch });
      return yield* Effect.try({
        try: () => gitWorktreeSummarySchema.parse({ branch, worktreePath }),
        catch: (cause) => new HostValidationError({ message: errorMessage(cause), cause }),
      });
    }),
});
