import { testWorkspaceCheckout } from "../../test-support/runner-fixture";
import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import type { GitCurrentBranch } from "@openducktor/contracts";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { toLocalChanges } from "../../test-support/local-changes-fixture";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "../../test-support/testing-library-fake-timers";
import { type TaskGitPanelInput, useTaskGitPanel } from "./use-task-git-panel";

setupTestingLibraryFakeTimers();

const input: TaskGitPanelInput = {
  repo: testWorkspaceCheckout("/repo"),
  taskId: "task-1",
  contextMode: "worktree",
  sessionWorktreePath: "/repo/worktree",
  viewKey: "task-1",
  repositoryBranchKey: null,
  savedTarget: undefined,
  savedTargetError: null,
  taskWorktreeVersion: null,
  repoSettings: {},
  repoSettingsError: null,
  loadRepoSettings: async () => ({}),
  isEnabled: true,
  resolveWorktree: true,
  hasSelectedTask: true,
  refreshOnFocus: false,
  visibility: { isHidden: () => false, subscribe: () => () => {} },
};

test.each([
  { name: "a named branch", checkout: { name: "feature", detached: false } },
  { name: "a detached HEAD", checkout: { detached: true } },
  { name: "a failed read", checkout: null },
])("loads local changes once the checkout settles on $name", async ({ checkout }) => {
  const read = Promise.withResolvers<GitCurrentBranch>();
  const readLocal = mock(async () =>
    toLocalChanges({
      currentBranch: checkout ?? { name: "feature", detached: false },
      fileStatuses: [{ path: "notes.md", status: "M", staged: false }],
      fileDiffs: [],
      targetAheadBehind: { ahead: 0, behind: 0 },
      upstreamAheadBehind: { outcome: "tracking", ahead: 0, behind: 0 },
      snapshot: {
        effectiveWorkingDir: "/repo/worktree",
        targetBranch: "HEAD",
        diffScope: "uncommitted",
        observedAtMs: 1,
        hashVersion: 1,
        statusHash: "0123456789abcdef",
        diffHash: "fedcba9876543210",
      },
    }),
  );
  const connection = createTestClientConnection({
    client: { gitGetCurrentBranch: () => read.promise, gitGetLocalChanges: readLocal },
  });
  const panel = renderHook(useTaskGitPanel, {
    initialProps: input,
    wrapper: ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
    ),
  });
  try {
    expect(panel.result.current.worktree.path).toBe("/repo/worktree");
    expect(panel.result.current.branchSettled).toBe(false);
    expect(panel.result.current.diffData.isLoading).toBe(true);
    expect(readLocal).not.toHaveBeenCalled();

    await act(async () => {
      if (checkout) read.resolve(checkout);
      else read.reject(new Error("Git could not read the checkout."));
    });

    await waitFor(() => expect(panel.result.current.branchSettled).toBe(true));
    expect(panel.result.current.currentBranch).toEqual(checkout);
    await waitFor(() =>
      expect(
        panel.result.current.diffData.scopeStatesByScope.uncommitted.fileStatuses[0]?.path,
      ).toBe("notes.md"),
    );
    expect(readLocal).toHaveBeenCalledTimes(1);
  } finally {
    panel.unmount();
    connection.queryClient.clear();
  }
});

test("a task without a worktree shows that state, and its Refresh ends without an error", async () => {
  const taskWorktreeGet = mock(async () => null);
  const { panel, close } = renderPanelWithoutSession(taskWorktreeGet);
  try {
    await waitFor(() => expect(panel.result.current.worktree.status).toBe("missing"));
    expect(panel.result.current.diffData).toMatchObject({
      worktreeMissing: true,
      isLoading: false,
      comparisonPending: false,
    });

    const states: string[] = [];
    await act(async () => {
      const refresh = panel.result.current.manualRefresh.refresh();
      states.push(panel.result.current.worktree.status);
      await refresh;
    });
    states.push(panel.result.current.worktree.status);
    expect(taskWorktreeGet).toHaveBeenCalledTimes(2);
    expect(states).toEqual(["missing", "missing"]);
    expect(panel.result.current.manualRefresh).toMatchObject({
      isRefreshing: false,
      refreshError: null,
    });
  } finally {
    close();
  }
});

test("a Refresh ends with its reason when the worktree read fails", async () => {
  const taskWorktreeGet = mock(async () => {
    throw new Error("The host could not read the worktree.");
  });
  const { panel, close } = renderPanelWithoutSession(taskWorktreeGet);
  try {
    await waitFor(() => expect(panel.result.current.worktree.status).toBe("failed"));
    expect(panel.result.current.diffData.comparisonUnavailableReason).toContain(
      "The host could not read the worktree.",
    );
    act(() => {
      void panel.result.current.manualRefresh.refresh();
    });
    expect(panel.result.current.manualRefresh.isRefreshing).toBe(true);
    await waitFor(() => expect(panel.result.current.manualRefresh.isRefreshing).toBe(false));
    expect(panel.result.current.manualRefresh.refreshError).toBe(
      "The host could not read the worktree.",
    );
  } finally {
    close();
  }
});

const renderPanelWithoutSession = (taskWorktreeGet: () => Promise<null>) => {
  const connection = createTestClientConnection({ client: { taskWorktreeGet } });
  const panel = renderHook(useTaskGitPanel, {
    initialProps: { ...input, sessionWorktreePath: null },
    wrapper: ({ children }: PropsWithChildren) => (
      <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
    ),
  });
  return {
    panel,
    close: () => {
      panel.unmount();
      connection.queryClient.clear();
    },
  };
};
