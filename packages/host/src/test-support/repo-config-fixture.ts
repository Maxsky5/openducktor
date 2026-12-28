import { type RepoConfig, repoConfigSchema } from "@openducktor/contracts";
import type { z } from "zod";
import { TEST_RUNNER_ID } from "./runner-id";

/**
 * A parsed workspace config with the required fields set. A test passes only the fields that it
 * checks.
 */
export const repoConfigFixture = (
  overrides: Partial<z.input<typeof repoConfigSchema>> = {},
): RepoConfig =>
  repoConfigSchema.parse({
    workspaceId: "repo",
    workspaceName: "Repo",
    environment: {},
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
    defaultTargetBranch: { remote: "origin", branch: "main" },
    ...overrides,
  });

/** A parsed workspace config as the server keeps it: without the checkout of the runner. */
export const serverRepoConfigFixture = (
  overrides: Partial<z.input<typeof repoConfigSchema>> = {},
): Omit<RepoConfig, "checkouts"> => {
  const { checkouts: _checkouts, ...repo } = repoConfigFixture(overrides);
  return repo;
};
