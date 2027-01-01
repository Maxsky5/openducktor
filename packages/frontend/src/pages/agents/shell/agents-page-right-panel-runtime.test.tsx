import {
  TEST_RUNNER_ID,
  testTwoRunnerWorkspace,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runner-keys";
import type { ComponentProps, ReactNode } from "react";
import * as tabsModule from "@/components/features/agents/use-task-execution-tool-tabs";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import { WorkspaceBranchStateContext } from "@/state/app-state-contexts";
import {
  createTaskCardFixture,
  createWorkspaceRecordFixture,
} from "@/test-utils/shared-test-fixtures";
import * as modelModule from "../right-panel/use-agents-page-right-panel-model";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { render, screen } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { filesystemQueryKeys } from "@openducktor/frontend-core/queries/filesystem";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { createAgentSessionsStore } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { AgentSessionsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import * as refreshModule from "@/features/agent-studio-build-tools/use-agent-studio-build-worktree-refresh";
import {
  AgentsPageBuildWorktreeRefreshRuntime,
  AgentsPageRightPanelRuntime,
  AgentsPageSelectedFileRefreshRuntime,
} from "./agents-page-right-panel-runtime";
import type { WorktreeRefreshRef } from "./use-forwarded-worktree-refresh";

let refreshHookSpy: { mockRestore(): void };
const useBuildWorktreeRefreshMock = mock(
  (_args: Parameters<typeof refreshModule.useAgentStudioBuildWorktreeRefresh>[0]) => {},
);

beforeEach(() => {
  useBuildWorktreeRefreshMock.mockClear();
  refreshHookSpy = spyOn(refreshModule, "useAgentStudioBuildWorktreeRefresh").mockImplementation(
    useBuildWorktreeRefreshMock,
  );
});

afterEach(() => {
  refreshHookSpy.mockRestore();
});

test("forwards a builder refresh while the right panel is open", async () => {
  const refreshWorktree = mock<NonNullable<WorktreeRefreshRef["current"]>>(async () => {});
  const refreshWorktreeRef: WorktreeRefreshRef = { current: refreshWorktree };
  render(
    <AgentSessionsContext value={createAgentSessionsStore("workspace-1")}>
      <AgentsPageBuildWorktreeRefreshRuntime
        isPanelOpen
        selectedView={{ role: "build", sessionIdentity: null }}
        refreshWorktreeRef={refreshWorktreeRef}
      />
    </AgentSessionsContext>,
  );

  const args = useBuildWorktreeRefreshMock.mock.calls[0]?.[0];
  if (!args) throw new Error("Expected the builder refresh callback");
  expect(args.selectedView).toEqual({ role: "build", loadedSession: null });
  await args.refreshWorktree("soft");
  expect(refreshWorktree).toHaveBeenCalledWith("soft");

  refreshWorktreeRef.current = null;
  expect(await args.refreshWorktree("soft")).toBeUndefined();
  expect(refreshWorktree).toHaveBeenCalledTimes(1);
});

test("invalidates the visible file when the panel is hidden", async () => {
  const connection = createTestClientConnection();
  const { queryClient } = connection;
  const selectedFile = {
    rootPath: "/repo/worktrees/task-1",
    relativePath: "src/index.ts",
  };
  const selectedFileQueryKey = filesystemQueryKeys.textFile(
    TEST_RUNNER_ID,
    selectedFile.rootPath,
    selectedFile.relativePath,
  );
  const unrelatedFileQueryKey = filesystemQueryKeys.textFile(
    TEST_RUNNER_ID,
    "/other-workspace",
    "src/other.ts",
  );
  queryClient.setQueryData(selectedFileQueryKey, { content: "before" });
  queryClient.setQueryData(unrelatedFileQueryKey, { content: "other" });
  render(
    <QueryProvider connection={connection}>
      <AgentSessionsContext value={createAgentSessionsStore("workspace-1")}>
        <AgentsPageSelectedFileRefreshRuntime
          runnerId={TEST_RUNNER_ID}
          rootPaths={[selectedFile.rootPath]}
          selectedView={{ role: "build", sessionIdentity: null }}
        />
      </AgentSessionsContext>
    </QueryProvider>,
  );

  const refreshWorktree = useBuildWorktreeRefreshMock.mock.calls[0]?.[0]?.refreshWorktree;
  expect(refreshWorktree).toBeFunction();
  await refreshWorktree?.("soft");

  expect(queryClient.getQueryState(selectedFileQueryKey)?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(unrelatedFileQueryKey)?.isInvalidated).toBe(false);
});

test("the branch control of a task in the repository folder shows the runner of the task", async () => {
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  const workspace = createWorkspaceRecordFixture({ workspaceId: "workspace-1", checkouts });
  const connection = createTestClientConnection({
    client: {
      gitGetBranches: async () => [],
      gitGetCurrentBranch: async () => ({ name: "studio-branch", detached: false }),
    },
  });
  connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  let control: ReactNode = null;
  // SAFETY: the component only adds the branch control to this model.
  const model = {
    toolsModel: { gitModel: {} },
    refreshWorktree: async () => {},
  } as never;
  const modelSpy = spyOn(modelModule, "useAgentsPageRightPanelModel").mockReturnValue(model);
  const tabsSpy = spyOn(tabsModule, "useTaskExecutionToolTabs").mockImplementation((tools) => {
    control = tools.gitModel.repositoryBranchControl;
    return {};
  });
  // SAFETY: the mocked model reads the other arguments, so the component uses only the task.
  const args: ComponentProps<typeof AgentsPageRightPanelRuntime> = {
    selectedView: { selectedTask: createTaskCardFixture({ runnerId: remote.runnerId }) },
  } as never;
  try {
    render(
      <AgentsPageRightPanelRuntime
        {...args}
        renderPanel={false}
        refreshWorktreeRef={{ current: null }}
      />,
    );
    render(
      <QueryProvider connection={connection}>
        <WorkspacePreviewTransitionGuardProvider>
          <WorkspaceBranchStateContext
            value={{
              activeWorkspace: workspace,
              branches: [],
              activeBranch: { name: "local-branch", detached: false },
              isLoadingBranches: false,
              isSwitchingBranch: false,
              branchSyncDegraded: false,
              switchBranch: async () => {},
            }}
          >
            {control}
          </WorkspaceBranchStateContext>
        </WorkspacePreviewTransitionGuardProvider>
      </QueryProvider>,
    );
    await screen.findByRole("button", { name: /^Current branch: studio-branch/ });
  } finally {
    modelSpy.mockRestore();
    tabsSpy.mockRestore();
  }
});
