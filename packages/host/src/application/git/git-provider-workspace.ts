import { CurrentRunner } from "../../ports/runner-registry-port";
import type {
  WorkspaceSettingsService,
  WorkspaceSettingsError,
} from "../workspaces/workspace-settings-service";
import type { RepoConfig, WorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { HostValidationError } from "../../effect/host-errors";
import type {
  GitProviderReadScope,
  GitProviderWorkspace,
} from "../../ports/git-provider-workspace";

/** The fields of a workspace that a Git provider reads, with the folder of its checkout. */
export const gitProviderWorkspaceOf = (
  repoConfig: Pick<RepoConfig, "workspaceId" | "git" | "checkouts">,
): Effect.Effect<GitProviderWorkspace, HostValidationError> =>
  Effect.map(requireCheckout(repoConfig), ({ repoPath }) => ({
    workspaceId: repoConfig.workspaceId,
    git: repoConfig.git,
    repoPath,
  }));

export type ProviderSettings = Pick<
  WorkspaceSettingsService,
  "getLocalRepoConfig" | "getEffectiveRepoConfig"
>;

export const readGitProviderScope = (
  settings: ProviderSettings,
  workspace: WorkspaceRef,
): Effect.Effect<GitProviderReadScope, WorkspaceSettingsError | HostValidationError> =>
  Effect.gen(function* () {
    if (yield* CurrentRunner) {
      return yield* gitProviderWorkspaceOf(yield* settings.getLocalRepoConfig(workspace));
    }
    const { workspaceId, git } = yield* settings.getEffectiveRepoConfig(workspace, "server");
    return { workspaceId, git, repoPath: null };
  });
