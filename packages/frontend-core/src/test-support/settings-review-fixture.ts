import type { RepoSharedSettingsReview, SharedRepoSettingsFile } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "./runner-fixture";

/** The review of a trusted checkout whose shared file has `values`. */
export const settingsReview = (
  values: SharedRepoSettingsFile,
  overrides: Partial<RepoSharedSettingsReview> = {},
): RepoSharedSettingsReview => ({
  workspaceId: "repo",
  runnerId: TEST_RUNNER_ID,
  repoPath: "/repo",
  settingsPath: "/repo/.openducktor.json",
  workflowsPath: "/repo/.openducktor/workflows",
  trust: "trusted",
  reviewRevision: "review-1",
  settings: { state: "valid", revision: "file-1", values },
  commands: { digest: "commands-1", items: [] },
  workflows: [],
  overrides: {},
  local: {},
  effective: {
    environment: {},
    defaultTargetBranch: { remote: "origin", branch: "main" },
    branchPrefix: "odt",
    agentDefaults: {},
    promptOverrides: {},
    promptAppends: {},
    actions: { items: [], defaultActionId: null },
    hooks: { beforeWorktreeRemoval: [] },
    worktreeCopyPaths: [],
  },
  sources: [],
  blocked: null,
  inactive: [],
  ...overrides,
});
