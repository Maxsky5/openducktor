import type { RepoConfig } from "@openducktor/contracts";
import type { GitProviderWorkspace } from "../../ports/git-provider-workspace";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";

/** The provider fields of a workspace config, with the checkout folder that callers pass. */
const providerWorkspace = (
  repoConfig: Pick<RepoConfig, "workspaceId" | "git" | "checkouts">,
  repoPath = repoConfig.checkouts[0]?.checkout?.repoPath ?? "/repo",
): GitProviderWorkspace => ({
  workspaceId: repoConfig.workspaceId,
  git: repoConfig.git,
  repoPath,
});

/** A provider workspace from a parsed workspace config with the checkout folder `/repo`. */
export const providerWorkspaceFixture = (
  overrides: Parameters<typeof repoConfigFixture>[0] = {},
): GitProviderWorkspace => providerWorkspace(repoConfigFixture(overrides));
