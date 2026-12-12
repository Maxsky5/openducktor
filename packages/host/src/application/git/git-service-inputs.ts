import type {
  GitCurrentBranch,
  GitReadContext,
  GitConflictOperation,
  GitDiffScope,
  GitTargetBranch,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostDependencyError, HostValidationError } from "../../effect/host-errors";
import type { MachineCheckoutReadPort } from "../../ports/checkout-read-port";
import type { MachineGitPort } from "../../ports/git-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { WorktreeBasesPort } from "../../ports/worktree-bases-port";
import type { MachineWorktreeFilePort, WorktreeFilePort } from "../../ports/worktree-file-port";
import type { WorkspaceCheckoutsPort } from "../../ports/workspace-checkouts-port";
import { missingCheckout } from "../../domain/workspace-checkout";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-model";
import type { RemoteFetchService } from "./remote-fetch-service";

/** The ports of the Git service. It runs on the runner of the checkout. */
export type CreateGitServiceInput = {
  gitPort: MachineGitPort;
  checkoutReads: Pick<
    MachineCheckoutReadPort,
    "resolveGitDirectory" | "readComparisonTarget" | "readHistoryPage"
  >;
  filesystem: Pick<FilesystemPort, "exists">;
  /** The checkouts of the runner. Each command with a workspace reads the checkout folder here. */
  checkouts: Pick<WorkspaceCheckoutsPort, "read">;
  /**
   * The saved settings of the server. Only a workspace without a checkout on the runner reads
   * them, so that its error tells an unknown workspace from a workspace without a checkout.
   */
  workspaceSettings: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
  /** The worktree folders of the runner. */
  worktreeBases: Pick<WorktreeBasesPort, "managedBase">;
  worktreeFiles: Pick<
    MachineWorktreeFilePort,
    "pathIsWithinRoot" | "removePathIfPresent" | "resolvePathWithinRoot" | "resolveWorktreePath"
  >;
  /** The fetch that merge detection shares. */
  remoteFetch: RemoteFetchService;
};
/** A folder of a runner, before it has a workspace. */
export type GitPathInput = { repoPath: string };
/** A directory of the checkout of a workspace: the checkout folder or one of its worktrees. */
export type GitScopeInput = {
  readContext?: GitReadContext | undefined;
  workspaceId: string;
  workingDir?: string | undefined;
};
export type GitAheadBehindInput = GitScopeInput & {
  targetBranch: string;
};
export type GitComparisonTargetInput = GitScopeInput & { target: GitTargetBranch };
export type GitSwitchBranchInput = {
  branch: string;
  create: boolean;
  workspaceId: string;
};
export type GitCreateWorktreeInput = {
  branch: string;
  createBranch: boolean;
  workspaceId: string;
  worktreePath: string;
};
export type GitRemoveWorktreeInput = {
  force: boolean;
  workspaceId: string;
  worktreePath: string;
};
export type GitCommitAllInput = GitScopeInput & {
  message: string;
  expectedBranch?: GitCurrentBranch;
};
export type GitPushBranchInput = GitScopeInput & {
  branch: string;
  forceWithLease?: boolean;
  remote: string;
  setUpstream?: boolean;
};
export type GitRebaseBranchInput = GitScopeInput & {
  targetBranch: string;
};
export type GitAbortConflictInput = GitScopeInput & {
  operation: GitConflictOperation;
};
export type GitDiffInput = GitScopeInput & {
  targetBranch?: string;
};
export type GitWorktreeStatusInput = GitScopeInput & {
  diffScope: GitDiffScope;
  targetBranch: string;
};
export const validateWorktreePathSegments = (
  worktreePath: string,
): Effect.Effect<void, HostValidationError> => {
  const segments =
    process.platform === "win32" ? worktreePath.split(/[\\/]/) : worktreePath.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return Effect.fail(
      new HostValidationError({
        message: "worktree path cannot contain '.' or '..' segments",
        field: "worktreePath",
      }),
    );
  }
  return Effect.void;
};
/**
 * The checkout of a workspace on the runner. A workspace without one fails with the error of the
 * server settings: an unknown workspace, or a workspace without a checkout.
 */
export const readWorkspaceCheckout = (
  { checkouts, workspaceSettings }: Pick<CreateGitServiceInput, "checkouts" | "workspaceSettings">,
  workspaceId: string,
) =>
  Effect.gen(function* () {
    const checkout = yield* checkouts.read(workspaceId);
    if (checkout) return checkout;
    yield* workspaceSettings.getLocalRepoConfig(workspaceId);
    return yield* missingCheckout(workspaceId);
  });
export const requireWorktreeFiles = (
  worktreeFiles: WorktreeFilePort | undefined,
): Effect.Effect<WorktreeFilePort, HostDependencyError> => {
  if (!worktreeFiles) {
    return Effect.fail(
      new HostDependencyError({
        dependency: "worktreeFiles",
        operation: "git.worktree_mutation",
        message: "Worktree file port is required for git worktree mutation commands.",
      }),
    );
  }
  return Effect.succeed(worktreeFiles);
};
