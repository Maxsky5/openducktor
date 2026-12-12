import { TEST_RUNNER_ID, testWorkspaceCheckout } from "../../test-support/runner-fixture";
import "../../test-support/dom-environment";
import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "../../test-support/testing-library-fake-timers";
import type { AppVisibility } from "../../platform/app-visibility";
import { useWorkspaceSessionBranch } from "./use-workspace-session-branch";

import { filesystemQueryKeys } from "../../queries/filesystem";
import { currentBranchQueryOptions, worktreeBranchQueryOptions } from "../../queries/git";

setupTestingLibraryFakeTimers();

const repo = testWorkspaceCheckout("/repo");
const visibility: AppVisibility = { isHidden: () => false, subscribe: () => () => {} };

test("switching worktrees refreshes file data when both branches have the same name", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createTestClientConnection({
    queryClient,
    client: { gitGetCurrentBranch: async () => ({ name: "main", detached: false }) },
  });
  for (const path of ["/repo/first", "/repo/second"]) {
    queryClient.setQueryData(worktreeBranchQueryOptions(repo, path).queryKey, {
      name: "main",
      detached: false,
    });
    queryClient.setQueryData(filesystemQueryKeys.tree(TEST_RUNNER_ID, path), "cached tree");
  }
  const view = renderHook(
    ({ path }) =>
      useWorkspaceSessionBranch({
        repo,
        workingDirectory: path,
        isWorktree: true,
        isSwitchingBranch: false,
        activeBranch: null,
        visibility,
      }),
    {
      initialProps: { path: "/repo/first" },
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    },
  );
  try {
    await waitFor(() => expect(view.result.current.previewBranch).toBe("branch:main"));
    view.rerender({ path: "/repo/second" });
    await waitFor(() =>
      expect(
        queryClient.getQueryState(filesystemQueryKeys.tree(TEST_RUNNER_ID, "/repo/second")),
      ).toBeUndefined(),
    );
  } finally {
    view.unmount();
    queryClient.clear();
  }
});

test.each([
  { name: "repository", isWorktree: false, workingDirectory: "/repo" },
  { name: "worktree", isWorktree: true, workingDirectory: "/repo/worktree" },
])(
  "$name manual branch reads clear a failed read and recover",
  async ({ isWorktree, workingDirectory }) => {
    let name = "main";
    let fails = false;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({
      queryClient,
      client: {
        gitGetCurrentBranch: async () => {
          if (fails) throw new Error("Branch read failed");
          return { name, detached: false };
        },
      },
    });
    const view = renderHook(
      () =>
        useWorkspaceSessionBranch({
          repo,
          workingDirectory,
          isWorktree,
          isSwitchingBranch: false,
          activeBranch: { name: "main", detached: false },
          visibility,
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
      },
    );
    try {
      await waitFor(() => expect(view.result.current.previewBranch).toBe("branch:main"));
      name = "feature";
      await act(async () => {
        expect(await view.result.current.readBranch()).toBe(
          isWorktree ? "branch:feature" : "feature",
        );
      });
      await waitFor(() => expect(view.result.current.previewBranch).toBe("branch:feature"));

      fails = true;
      await act(async () => {
        await expect(view.result.current.readBranch()).rejects.toThrow("Branch read failed");
      });
      await waitFor(() => expect(view.result.current.previewBranch).toBeNull());

      fails = false;
      name = "recovered";
      await act(async () => {
        await view.result.current.readBranch();
      });
      await waitFor(() => expect(view.result.current.previewBranch).toBe("branch:recovered"));
    } finally {
      view.unmount();
      queryClient.clear();
    }
  },
);

test("a worktree branch check keeps Git ready while the file preview waits", async () => {
  let holdRead = false;
  const release = Promise.withResolvers<void>();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createTestClientConnection({
    queryClient,
    client: {
      gitGetCurrentBranch: async () => {
        if (holdRead) await release.promise;
        return { name: "main", detached: false };
      },
    },
  });
  const view = renderHook(
    () =>
      useWorkspaceSessionBranch({
        repo,
        workingDirectory: "/repo/worktree",
        isWorktree: true,
        isSwitchingBranch: false,
        activeBranch: { name: "repo-root", detached: false },
        visibility,
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    },
  );
  try {
    await waitFor(() => expect(view.result.current.previewBranch).toBe("branch:main"));
    holdRead = true;
    let pending!: Promise<string>;
    act(() => {
      pending = view.result.current.readBranch();
    });
    await waitFor(() => expect(view.result.current.previewBranch).toBeNull());
    expect(view.result.current.branchKey).toBe("branch:main");
    expect(view.result.current.branchReady).toBe(true);
    await act(async () => {
      release.resolve();
      await pending;
    });
    await waitFor(() => expect(view.result.current.previewBranch).toBe("branch:main"));
  } finally {
    release.resolve();
    view.unmount();
    queryClient.clear();
  }
});

test.each([
  { name: "repository", isWorktree: false, workingDirectory: "/repo" },
  { name: "worktree", isWorktree: true, workingDirectory: "/repo/worktree" },
])(
  "$name detached branch keys stay after a commit, and the checkout shows the new commit",
  async ({ isWorktree, workingDirectory }) => {
    let revision = "first";
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({
      queryClient,
      client: { gitGetCurrentBranch: async () => ({ detached: true, revision }) },
    });
    const branchQuery = isWorktree
      ? worktreeBranchQueryOptions(repo, workingDirectory)
      : currentBranchQueryOptions(repo);
    queryClient.setQueryData(branchQuery.queryKey, { detached: true, revision });
    const view = renderHook(
      () =>
        useWorkspaceSessionBranch({
          repo,
          workingDirectory,
          isWorktree,
          isSwitchingBranch: false,
          activeBranch: null,
          visibility,
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
      },
    );
    try {
      expect(view.result.current.branchKey).toBe("detached");
      await waitFor(
        () =>
          expect(
            (isWorktree ? view.result.current.worktreeBranch : view.result.current.rootBranch)
              .isFetching,
          ).toBe(false),
        { timeout: 500 },
      );
      revision = "second";
      await act(async () => {
        expect(await view.result.current.readBranch()).toBe("detached");
      });
      // The Git reads keep their keys and data, and the checkout shows the new commit.
      await waitFor(() => expect(view.result.current.currentBranch?.revision).toBe("second"), {
        timeout: 500,
      });
      expect(view.result.current.branchKey).toBe("detached");
    } finally {
      view.unmount();
      queryClient.clear();
    }
  },
);
