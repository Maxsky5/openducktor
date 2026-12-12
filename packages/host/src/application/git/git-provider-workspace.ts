import type { RepoConfig } from "@openducktor/contracts";
import { Effect } from "effect";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { HostValidationError } from "../../effect/host-errors";
import type { GitProviderWorkspace } from "../../ports/git-provider-workspace";

/** The fields of a workspace that a Git provider reads, with the folder of its checkout. */
export const gitProviderWorkspaceOf = (
  repoConfig: Pick<RepoConfig, "workspaceId" | "git" | "checkout">,
): Effect.Effect<GitProviderWorkspace, HostValidationError> =>
  Effect.map(requireCheckout(repoConfig), ({ repoPath }) => ({
    workspaceId: repoConfig.workspaceId,
    git: repoConfig.git,
    repoPath,
  }));
