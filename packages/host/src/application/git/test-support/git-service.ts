import { createSessionFoldersTestDouble } from "../../../test-support/session-folders";
import { createCheckoutReads } from "../../runner-steps/git/checkout-reads";
import { createTestWorktreeBases } from "../../../test-support/worktree-bases";
import { Effect } from "effect";
import type { MachineGitPort } from "../../../ports/git-port";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createWorkspaceCheckoutsTestDouble } from "../../../test-support/runner-store-test-doubles";
import {
  createFilesystemPortTestDouble,
  createWorktreeFilePortTestDouble,
  unexpectedEffectCall,
} from "../../../test-support/service-test-doubles";
import { type CreateGitServiceInput, createGitService } from "../git-service";
import { createRemoteFetchService } from "../remote-fetch-service";

/** The workspace of the Git service tests. */
const GIT_TEST_WORKSPACE_ID = "repo";

/** The runner and workspace of a Git request of the tests. */
export const gitTestCheckout = { runnerId: TEST_RUNNER_ID, workspaceId: GIT_TEST_WORKSPACE_ID };

/** The worktree folders of the test runner: `/managed/<workspace>` by default. */
const gitTestWorktreeBases = createTestWorktreeBases({
  defaultWorktreeBasePath: (workspaceId) => `/managed/${workspaceId}`,
  resolveConfiguredPath: (rawPath) =>
    rawPath === "~/worktrees" ? "/home/user/worktrees" : rawPath,
});

/**
 * A Git service whose runner has the checkout of workspace `repo` at `repoPath()`. The folder is
 * read at each request, so a test can create it after the service. The checkout reads run on the
 * Git port, as the runner runs them.
 */
export const createCheckoutGitService = (
  gitPort: MachineGitPort,
  repoPath: () => string,
  input: Partial<Omit<CreateGitServiceInput, "gitPort" | "checkoutReads">> = {},
) => {
  const machine = {
    filesystem: createFilesystemPortTestDouble({}),
    checkouts: createWorkspaceCheckoutsTestDouble([], {
      read: (workspaceId) =>
        Effect.sync(() =>
          workspaceId === GIT_TEST_WORKSPACE_ID
            ? { workspaceId, repoPath: repoPath(), worktreeBasePath: null }
            : null,
        ),
    }),
    worktreeBases: gitTestWorktreeBases,
  };
  return createGitService({
    ...machine,
    workspaceSettings: {
      getLocalRepoConfig: unexpectedEffectCall("workspace settings", "getLocalRepoConfig"),
    },
    worktreeFiles: createWorktreeFilePortTestDouble({}),
    remoteFetch: createRemoteFetchService(gitPort),
    ...input,
    gitPort,
    checkoutReads: createCheckoutReads({
      ...machine,
      git: gitPort,
      sessionFolders: createSessionFoldersTestDouble(),
    }),
  });
};
