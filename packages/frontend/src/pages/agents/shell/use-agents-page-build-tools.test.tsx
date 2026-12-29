import {
  testWorkspaceCheckout,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as buildToolsSnapshotModule from "@/features/agent-studio-build-tools/use-agent-studio-build-tools-worktree-snapshot";
import * as gitActionsModule from "../use-agent-studio-git-actions";
import { useAgentsPageBuildTools } from "./use-agents-page-build-tools";
import { createHookHarness, createSelectedSession } from "../agent-studio-test-utils";
import {
  createBuildToolsSnapshotFixture,
  createGitActionsFixture,
} from "./agents-page-build-tools.test-support";

type HookArgs = Parameters<typeof useAgentsPageBuildTools>[0];

let testSpies: Array<{ mockRestore(): void }> = [];

const snapshotState = { current: createBuildToolsSnapshotFixture() };
const gitActionsState = { current: createGitActionsFixture(null) };
const snapshotMock = mock<typeof buildToolsSnapshotModule.useAgentStudioBuildToolsWorktreeSnapshot>(
  () => snapshotState.current,
);
const gitActionsMock = mock<typeof gitActionsModule.useAgentStudioGitActions>(
  () => gitActionsState.current,
);
const resolveGitConflict = mock(async () => false as const);

const createArgs = (overrides: Partial<HookArgs> = {}): HookArgs => ({
  activeWorkspace: {
    workspaceId: "workspace-repo",
    workspaceName: "Repo",
    checkouts: testWorkspaceRecordCheckouts(),
  },
  activeBranch: null,
  selectedView: {
    role: "build",
    taskId: "task-1",
    selectedTask: null,
    selectedSession: createSelectedSession(),
  },
  isDiffsActive: true,
  isPanelOpen: true,
  repoSettings: null,
  repoSettingsError: null,
  loadRepoSettings: async () => {
    throw new Error("Unexpected repository settings read.");
  },
  onResolveGitConflict: resolveGitConflict,
  ...overrides,
});

beforeEach(() => {
  snapshotState.current = createBuildToolsSnapshotFixture();
  gitActionsState.current = createGitActionsFixture(null);
  snapshotMock.mockClear();
  gitActionsMock.mockClear();
  testSpies = [
    spyOn(buildToolsSnapshotModule, "useAgentStudioBuildToolsWorktreeSnapshot").mockImplementation(
      snapshotMock,
    ),
    spyOn(gitActionsModule, "useAgentStudioGitActions").mockImplementation(gitActionsMock),
  ];
});

afterEach(() => {
  for (const testSpy of testSpies) testSpy.mockRestore();
  testSpies = [];
});

describe("useAgentsPageBuildTools", () => {
  test("loads git data only while the Diffs tab of an open panel is active", async () => {
    const harness = createHookHarness(useAgentsPageBuildTools, createArgs());
    await harness.mount();
    expect(snapshotMock.mock.calls.at(-1)?.[0]).toMatchObject({
      isGitTabActive: true,
      isRightPanelOpen: true,
    });

    await harness.update(createArgs({ isDiffsActive: false }));
    expect(snapshotMock.mock.calls.at(-1)?.[0]).toMatchObject({
      isGitTabActive: false,
      isRightPanelOpen: true,
    });

    await harness.update(createArgs({ isDiffsActive: false, isPanelOpen: false }));
    expect(snapshotMock.mock.calls.at(-1)?.[0]).toMatchObject({
      isGitTabActive: false,
      isRightPanelOpen: false,
    });
    await harness.unmount();
  });

  test("passes unmerged files and the conflict resolution to the git actions", async () => {
    snapshotState.current.diffData.fileStatuses = [
      { path: "src/conflict.ts", staged: false, status: "unmerged" },
      { path: "src/clean.ts", staged: false, status: "modified" },
    ];
    const harness = createHookHarness(useAgentsPageBuildTools, createArgs());
    await harness.mount();

    expect(gitActionsMock.mock.calls.at(-1)?.[0]).toMatchObject({
      checkout: testWorkspaceCheckout("/repo", "workspace-repo"),
      detectedConflictedFiles: ["src/conflict.ts"],
      onResolveGitConflict: resolveGitConflict,
    });
    await harness.unmount();
  });
});
