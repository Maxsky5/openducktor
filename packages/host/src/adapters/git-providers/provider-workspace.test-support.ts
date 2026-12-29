import type { GitProviderWorkspace } from "../../ports/git-provider-workspace";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";

/** A provider workspace from a parsed workspace config with the checkout folder `/repo`. */
export const providerWorkspaceFixture = (
  overrides: Parameters<typeof repoConfigFixture>[0] = {},
): GitProviderWorkspace => {
  const { workspaceId, git, checkouts } = repoConfigFixture(overrides);
  return { workspaceId, git, repoPath: checkouts[0]?.checkout?.repoPath ?? "/repo" };
};
