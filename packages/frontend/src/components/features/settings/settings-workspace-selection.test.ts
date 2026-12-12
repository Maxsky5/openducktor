import { describe, expect, test } from "bun:test";
import type { SettingsRepoConfig, SettingsSnapshot } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { chooseInitialSettingsWorkspaceId } from "./settings-workspace-selection";

const createRepoConfig = (overrides: Partial<SettingsRepoConfig> = {}): SettingsRepoConfig => ({
  workspaceId: "repo-a",
  workspaceName: "Repo A",
  checkout: {
    runnerId: TEST_RUNNER_ID,
    repoPath: "/repo-a",
    worktreeBasePath: "  /tmp/worktrees  ",
  },
  branchPrefix: "  ",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {},
  hooks: {
    beforeWorktreeRemoval: [],
  },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
  ...overrides,
});

const createSnapshot = (workspaces: SettingsSnapshot["workspaces"]): SettingsSnapshot =>
  createSettingsSnapshotFixture({ workspaces });

describe("settings workspace selection", () => {
  test("selects initial repo using active workspace when available", () => {
    const snapshot = createSnapshot({
      "repo-b": createRepoConfig({
        workspaceId: "repo-b",
        workspaceName: "Repo B",
        checkout: { runnerId: TEST_RUNNER_ID, repoPath: "/repo-b" },
      }),
      "repo-a": createRepoConfig(),
    });

    expect(
      chooseInitialSettingsWorkspaceId(snapshot, { kind: "preferred", workspaceId: "repo-b" }),
    ).toBe("repo-b");
    expect(
      chooseInitialSettingsWorkspaceId(snapshot, { kind: "preferred", workspaceId: "missing" }),
    ).toBe("repo-a");
    expect(
      chooseInitialSettingsWorkspaceId(createSnapshot({}), {
        kind: "preferred",
        workspaceId: null,
      }),
    ).toBeNull();
  });

  test("requires an exact workspace match for explicit settings navigation", () => {
    const snapshot = createSnapshot({
      "repo-b": createRepoConfig({
        workspaceId: "repo-b",
        workspaceName: "Repo B",
        checkout: { runnerId: TEST_RUNNER_ID, repoPath: "/repo-b" },
      }),
      "repo-a": createRepoConfig(),
    });

    expect(
      chooseInitialSettingsWorkspaceId(snapshot, { kind: "required", workspaceId: "repo-b" }),
    ).toBe("repo-b");
    expect(
      chooseInitialSettingsWorkspaceId(snapshot, { kind: "required", workspaceId: "missing" }),
    ).toBeNull();
    expect(
      chooseInitialSettingsWorkspaceId(snapshot, { kind: "required", workspaceId: null }),
    ).toBeNull();
  });
});
