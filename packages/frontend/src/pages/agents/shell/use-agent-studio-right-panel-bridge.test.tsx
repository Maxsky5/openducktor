import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, mock, test } from "bun:test";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  createAgentSessionFixture,
  createSelectedSession,
  createTaskCardFixture,
} from "../agent-studio-test-utils";
import { createSessionPanelFixture } from "@/test-utils/session-panel-fixtures";
import { createBuildToolsFixture } from "./agents-page-build-tools.test-support";
import { useAgentStudioRightPanelBridge } from "./use-agent-studio-right-panel-bridge";

type HookArgs = Parameters<typeof useAgentStudioRightPanelBridge>[0];

const createPanelState = (panel: Partial<HookArgs["panel"]> = {}): HookArgs["panel"] =>
  createSessionPanelFixture({
    tabs: [
      { id: "document", kind: "document" },
      { id: "diffs", kind: "diffs" },
      { id: "files", kind: "files" },
    ],
    selectedTabId: "diffs",
    ...panel,
  });

const createSelectionView = (
  overrides: Partial<HookArgs["selection"]["view"]> = {},
): HookArgs["selection"]["view"] => {
  const loadedSession = createAgentSessionFixture({
    externalSessionId: "session-1",
    sessionAssociation: {
      kind: "workflow",
      workspaceId: "workspace-1",
      taskId: "task-1",
      role: "build",
    },

    status: "running",
    workingDirectory: "/repo/worktrees/task-1",
  });
  return {
    role: "build",
    taskId: "task-1",
    selectedTask: createTaskCardFixture({ id: "task-1", title: "Task 1" }),
    sessionsForTask: [],
    selectedSession: createSelectedSession({
      identity: toAgentSessionIdentity(loadedSession),
      activityState: "running",
      selectedModel: loadedSession.selectedModel,
      loadedSession,
    }),
    launchActionId: "build_implementation_start",
    isTaskReady: true,
    ...overrides,
  };
};

const createArgs = (overrides: Partial<HookArgs> = {}): HookArgs => ({
  activeWorkspace: {
    workspaceId: "workspace-repo",
    workspaceName: "Repo",
    checkouts: testWorkspaceRecordCheckouts(),
  },
  buildTools: createBuildToolsFixture(),
  selection: {
    view: createSelectionView(),
  },
  panel: createPanelState(),
  pullRequestReviewUnavailableReason: null,
  documentsModel: null,
  fileContext: {
    runnerId: TEST_RUNNER_ID,
    rootPath: "/repo",
    targetBranch: null,
    unavailableReason: null,
  },
  files: { open: mock(() => {}), openFiles: [], openRootPaths: [] },
  setTaskTargetBranch: mock(async () => undefined),
  detectingPullRequestTaskIds: new Set<string>(),
  onDetectPullRequest: mock((_taskId: string) => {}),
  ...overrides,
});

const createHookHarness = (initialProps: HookArgs) =>
  createSharedHookHarness(useAgentStudioRightPanelBridge, initialProps);

describe("useAgentStudioRightPanelBridge", () => {
  test("builds the right-panel bridge model from orchestration selection", async () => {
    const args = createArgs();
    const harness = createHookHarness(args);

    try {
      await harness.mount();

      const state = harness.getLatest();
      expect(state.rightPanelBridge?.buildWorktreeRefresh.isPanelOpen).toBe(true);
      expect(state.rightPanelBridge?.rightPanel.activeWorkspace).toBe(args.activeWorkspace);
      expect(state.rightPanelBridge?.rightPanel.selectedView.taskId).toBe("task-1");
      expect(state.rightPanelBridge?.rightPanel.documentsModel).toBe(args.documentsModel);
      expect(state.rightPanelBridge?.rightPanel.buildTools).toBe(args.buildTools);
      expect(state.rightPanelBridge?.buildWorktreeRefresh.selectedView).toEqual({
        role: "build",
        sessionIdentity: args.selection.view.selectedSession.identity,
      });

      // A new message changes the loaded session, and the panels stay still.
      const { view } = args.selection;
      const loadedSession = view.selectedSession.loadedSession && {
        ...view.selectedSession.loadedSession,
      };
      await harness.update({
        ...args,
        selection: {
          view: { ...view, selectedSession: { ...view.selectedSession, loadedSession } },
        },
      });
      expect(harness.getLatest().rightPanelBridge).toBe(state.rightPanelBridge);
    } finally {
      await harness.unmount();
    }
  });

  test("omits bridge props without a selected task", async () => {
    const harness = createHookHarness(
      createArgs({ selection: { view: createSelectionView({ taskId: "", selectedTask: null }) } }),
    );

    try {
      await harness.mount();

      const state = harness.getLatest();
      expect(state.rightPanelBridge).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the bridge for an empty right panel, which shows the New tab launcher", async () => {
    const harness = createHookHarness(
      createArgs({ panel: createPanelState({ tabs: [], selectedTabId: null }) }),
    );

    try {
      await harness.mount();

      const state = harness.getLatest();
      expect(state.rightPanelBridge?.buildWorktreeRefresh.isPanelOpen).toBe(true);
      expect(state.rightPanelBridge?.rightPanel.panel.tabs).toEqual([]);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps refresh bridge props when the selected panel is closed", async () => {
    const harness = createHookHarness(
      createArgs({
        panel: createPanelState({ isVisible: false }),
      }),
    );

    try {
      await harness.mount();

      const state = harness.getLatest();
      expect(state.rightPanelBridge?.buildWorktreeRefresh.isPanelOpen).toBe(false);
      expect(state.selectedFileRefresh).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the refresh of open file tabs active when the panel is closed", async () => {
    const selectedFile = {
      rootPath: "/repo/worktrees/task-1",
      relativePath: "src/index.ts",
    };
    const harness = createHookHarness(
      createArgs({
        files: {
          open: mock(() => {}),
          openFiles: [selectedFile, selectedFile],
          openRootPaths: [selectedFile.rootPath],
        },
        panel: createPanelState({
          tabs: [{ id: "files", kind: "files" }],
          selectedTabId: "files",
          isVisible: false,
        }),
      }),
    );

    try {
      await harness.mount();

      const state = harness.getLatest();
      expect(state.rightPanelBridge?.buildWorktreeRefresh.isPanelOpen).toBe(false);
      expect(state.selectedFileRefresh).toEqual({
        runnerId: TEST_RUNNER_ID,
        rootPaths: [selectedFile.rootPath],
        selectedView: {
          role: "build",
          sessionIdentity: expect.objectContaining({ externalSessionId: "session-1" }),
        },
      });
    } finally {
      await harness.unmount();
    }
  });
});
