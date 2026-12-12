import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { GitCurrentBranch, RunnerWorkspaceRef } from "@openducktor/contracts";
import {
  testRunnerWorkspace,
  testWorkspaceCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { CancelledError, type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { render } from "@testing-library/react";
import { useLayoutEffect, useMemo } from "react";
import { toast } from "sonner";
import { gitQueryKeys } from "@openducktor/frontend-core/queries/git";
import { useWorkspaceBranchProbe } from "./use-workspace-branch-probe";
import { createBrowserListenerHarness } from "./workspace-browser-test-utils";
import { createWorkspaceHostClient, flush } from "./workspace-hook-test-fixtures";
import { WorkspaceHostProvider } from "./workspace-hook-test-utils";

interface QueryClientCaptureContract {
  current: QueryClient | null;
}

let workspaceHost = createWorkspaceHostClient();

beforeEach(() => {
  workspaceHost = createWorkspaceHostClient();
});

// The test connection uses the host client of the current test.
const WorkspaceHostWrapper = ({ children }: PropsWithChildren) => (
  <WorkspaceHostProvider host={workspaceHost}>{children}</WorkspaceHostProvider>
);

const workspaceIdOf = (repoPath: string): string => repoPath.replace(/^\//, "");
const checkoutOf = (repoPath: string) => testWorkspaceCheckout(repoPath, workspaceIdOf(repoPath));

type ProbeHarnessArgs = {
  activeRepoPath: string | null;
  isSwitchingWorkspace: boolean;
  isLoadingBranches: boolean;
  isSwitchingBranch: boolean;
  setBranchSyncDegraded: (workspaceId: string, value: boolean) => void;
  captureQueryClient?: (queryClient: QueryClient) => void;
};

const ProbeHarness = ({
  activeRepoPath,
  isSwitchingWorkspace,
  isLoadingBranches,
  isSwitchingBranch,
  setBranchSyncDegraded,
  captureQueryClient,
}: ProbeHarnessArgs) => {
  const queryClient = useQueryClient();

  useLayoutEffect(() => {
    captureQueryClient?.(queryClient);
  }, [captureQueryClient, queryClient]);

  const activeCheckout = useMemo(
    () => (activeRepoPath === null ? null : checkoutOf(activeRepoPath)),
    [activeRepoPath],
  );
  useWorkspaceBranchProbe({
    activeCheckout,
    isSwitchingWorkspace,
    isLoadingBranches,
    isSwitchingBranch,
    setBranchSyncDegraded,
  });

  return null;
};

describe("use-workspace-branch-probe", () => {
  test("refreshes branch membership when the cached branch identity is unchanged", async () => {
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();
    const currentBranch = {
      name: "main",
      detached: false,
      revision: "abc123",
    };
    const setBranchSyncDegraded = mock((_workspaceId: string, _value: boolean) => {});
    const gitGetBranches = mock(async () => []);
    const queryClientCapture: QueryClientCaptureContract = { current: null };
    workspaceHost.gitGetCurrentBranch = mock(async () => currentBranch);
    workspaceHost.gitGetBranches = gitGetBranches;

    const rendered = render(
      <ProbeHarness
        activeRepoPath="/repo-a"
        isSwitchingWorkspace={false}
        isLoadingBranches={false}
        isSwitchingBranch={false}
        setBranchSyncDegraded={setBranchSyncDegraded}
        captureQueryClient={(client) => {
          queryClientCapture.current = client;
        }}
      />,
      { wrapper: WorkspaceHostWrapper },
    );

    try {
      const queryClient = queryClientCapture.current;
      if (!queryClient) {
        throw new Error("Query client was not captured");
      }

      queryClient.setQueryData(gitQueryKeys.currentBranch(checkoutOf("/repo-a")), currentBranch);
      await triggerFocus();

      expect(gitGetBranches).toHaveBeenCalledWith(checkoutOf("/repo-a"));
      expect(setBranchSyncDegraded).toHaveBeenCalledWith("repo-a", false);
    } finally {
      rendered.unmount();
      restoreBrowserGlobals();
    }
  });

  test("retries a failed branch-list refresh when the branch identity is unchanged", async () => {
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();
    const setBranchSyncDegraded = mock((_workspaceId: string, _value: boolean) => {});
    const queryClientCapture: QueryClientCaptureContract = { current: null };
    const gitGetBranches = mock(async () => []);
    gitGetBranches.mockImplementationOnce(async () => {
      throw new Error("branch list unavailable");
    });
    workspaceHost.gitGetCurrentBranch = mock(async () => ({
      name: "feature",
      detached: false,
    }));
    workspaceHost.gitGetBranches = gitGetBranches;

    const rendered = render(
      <ProbeHarness
        activeRepoPath="/repo-a"
        isSwitchingWorkspace={false}
        isLoadingBranches={false}
        isSwitchingBranch={false}
        setBranchSyncDegraded={setBranchSyncDegraded}
        captureQueryClient={(client) => {
          queryClientCapture.current = client;
        }}
      />,
      { wrapper: WorkspaceHostWrapper },
    );

    try {
      const queryClient = queryClientCapture.current;
      if (!queryClient) {
        throw new Error("Query client was not captured");
      }

      queryClient.setQueryData(gitQueryKeys.currentBranch(checkoutOf("/repo-a")), {
        name: "main",
        detached: false,
      });
      await triggerFocus();
      await triggerFocus();

      expect(gitGetBranches).toHaveBeenCalledTimes(2);
      expect(setBranchSyncDegraded).toHaveBeenCalledWith("repo-a", true);
      expect(setBranchSyncDegraded).toHaveBeenLastCalledWith("repo-a", false);
    } finally {
      rendered.unmount();
      restoreBrowserGlobals();
    }
  });

  test("does not report degradation when a branch switch cancels the current branch probe", async () => {
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();
    const currentBranchDeferred = Promise.withResolvers<GitCurrentBranch>();
    const setBranchSyncDegraded = mock((_workspaceId: string, _value: boolean) => {});
    const queryClientCapture: QueryClientCaptureContract = { current: null };
    workspaceHost.gitGetCurrentBranch = mock(async () => currentBranchDeferred.promise);

    const toastError = spyOn(toast, "error").mockImplementation(() => "");
    toastError.mockClear();

    const rendered = render(
      <ProbeHarness
        activeRepoPath="/repo-a"
        isSwitchingWorkspace={false}
        isLoadingBranches={false}
        isSwitchingBranch={false}
        setBranchSyncDegraded={setBranchSyncDegraded}
        captureQueryClient={(client) => {
          queryClientCapture.current = client;
        }}
      />,
      { wrapper: WorkspaceHostWrapper },
    );

    try {
      await triggerFocus();
      expect(workspaceHost.gitGetCurrentBranch).toHaveBeenCalledTimes(1);

      const queryClient = queryClientCapture.current;
      if (!queryClient) {
        throw new Error("Query client was not captured");
      }

      await queryClient.cancelQueries(
        { queryKey: gitQueryKeys.currentBranch(checkoutOf("/repo-a")), exact: true },
        { silent: true },
      );
      await flush();

      expect(setBranchSyncDegraded).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
    } finally {
      currentBranchDeferred.resolve({ name: "main", detached: false });
      rendered.unmount();
      toastError.mockRestore();
      restoreBrowserGlobals();
    }
  });

  test("does not report degradation when branch refresh is cancelled", async () => {
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();
    const setBranchSyncDegraded = mock((_workspaceId: string, _value: boolean) => {});
    const gitGetBranches = mock(async () => {
      throw new CancelledError({ silent: true });
    });
    workspaceHost.gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
    }));
    workspaceHost.gitGetBranches = gitGetBranches;

    const toastError = spyOn(toast, "error").mockImplementation(() => "");
    toastError.mockClear();

    const rendered = render(
      <ProbeHarness
        activeRepoPath="/repo-a"
        isSwitchingWorkspace={false}
        isLoadingBranches={false}
        isSwitchingBranch={false}
        setBranchSyncDegraded={setBranchSyncDegraded}
      />,
      { wrapper: WorkspaceHostWrapper },
    );

    try {
      await triggerFocus();

      expect(gitGetBranches).toHaveBeenCalledWith(checkoutOf("/repo-a"));
      expect(setBranchSyncDegraded).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
      toastError.mockRestore();
      restoreBrowserGlobals();
    }
  });

  test("keeps listeners mounted while transient branch flags change", async () => {
    const {
      addWindowEventListener,
      removeWindowEventListener,
      addDocumentEventListener,
      removeDocumentEventListener,
      restoreBrowserGlobals,
    } = createBrowserListenerHarness();
    workspaceHost.gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
    }));
    const setBranchSyncDegraded = mock((_workspaceId: string, _value: boolean) => {});

    const rendered = render(
      <ProbeHarness
        activeRepoPath="/repo-a"
        isSwitchingWorkspace={false}
        isLoadingBranches={false}
        isSwitchingBranch={false}
        setBranchSyncDegraded={setBranchSyncDegraded}
      />,
      { wrapper: WorkspaceHostWrapper },
    );

    try {
      rendered.rerender(
        <ProbeHarness
          activeRepoPath="/repo-a"
          isSwitchingWorkspace={false}
          isLoadingBranches
          isSwitchingBranch={false}
          setBranchSyncDegraded={setBranchSyncDegraded}
        />,
      );
      rendered.rerender(
        <ProbeHarness
          activeRepoPath="/repo-a"
          isSwitchingWorkspace={false}
          isLoadingBranches={false}
          isSwitchingBranch
          setBranchSyncDegraded={setBranchSyncDegraded}
        />,
      );

      expect(addWindowEventListener.mock.calls.filter(([event]) => event === "focus")).toHaveLength(
        1,
      );
      expect(
        addDocumentEventListener.mock.calls.filter(([event]) => event === "visibilitychange"),
      ).toHaveLength(1);
      expect(removeWindowEventListener).not.toHaveBeenCalled();
      expect(removeDocumentEventListener).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
      restoreBrowserGlobals();
    }
  });

  test("suppresses stale degraded updates after the active repository changes", async () => {
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();
    const branchProbeDeferred = Promise.withResolvers<GitCurrentBranch>();
    const setBranchSyncDegraded = mock((_workspaceId: string, _value: boolean) => {});

    workspaceHost.gitGetCurrentBranch = mock(async () => branchProbeDeferred.promise);

    const rendered = render(
      <ProbeHarness
        activeRepoPath="/repo-a"
        isSwitchingWorkspace={false}
        isLoadingBranches={false}
        isSwitchingBranch={false}
        setBranchSyncDegraded={setBranchSyncDegraded}
      />,
      { wrapper: WorkspaceHostWrapper },
    );

    try {
      await triggerFocus();
      rendered.rerender(
        <ProbeHarness
          activeRepoPath="/repo-b"
          isSwitchingWorkspace={false}
          isLoadingBranches={false}
          isSwitchingBranch={false}
          setBranchSyncDegraded={setBranchSyncDegraded}
        />,
      );

      branchProbeDeferred.reject(new Error("permission denied while reading branch"));
      await flush();

      expect(setBranchSyncDegraded).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
      restoreBrowserGlobals();
    }
  });

  test("uses the committed repository without letting a stale probe release its gate", async () => {
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();
    const repoAProbe = Promise.withResolvers<GitCurrentBranch>();
    const repoBProbe = Promise.withResolvers<GitCurrentBranch>();
    const setBranchSyncDegraded = mock((_workspaceId: string, _value: boolean) => {});
    const gitGetCurrentBranch = mock(async ({ workspaceId }: RunnerWorkspaceRef) => {
      if (workspaceId === "repo-a") {
        return repoAProbe.promise;
      }

      return repoBProbe.promise;
    });

    workspaceHost.gitGetCurrentBranch = gitGetCurrentBranch;
    workspaceHost.gitGetBranches = mock(async () => []);

    const rendered = render(
      <ProbeHarness
        activeRepoPath="/repo-a"
        isSwitchingWorkspace={false}
        isLoadingBranches={false}
        isSwitchingBranch={false}
        setBranchSyncDegraded={setBranchSyncDegraded}
      />,
      { wrapper: WorkspaceHostWrapper },
    );

    try {
      await triggerFocus();
      expect(gitGetCurrentBranch).toHaveBeenCalledTimes(1);
      expect(gitGetCurrentBranch).toHaveBeenNthCalledWith(1, testRunnerWorkspace("repo-a"));

      rendered.rerender(
        <ProbeHarness
          activeRepoPath="/repo-b"
          isSwitchingWorkspace={false}
          isLoadingBranches={false}
          isSwitchingBranch={false}
          setBranchSyncDegraded={setBranchSyncDegraded}
        />,
      );

      await triggerFocus();
      expect(gitGetCurrentBranch).toHaveBeenCalledTimes(2);
      expect(gitGetCurrentBranch).toHaveBeenNthCalledWith(2, testRunnerWorkspace("repo-b"));

      repoAProbe.resolve({
        name: "main",
        detached: false,
      });
      await flush();

      expect(setBranchSyncDegraded).not.toHaveBeenCalled();
      await triggerFocus();
      expect(gitGetCurrentBranch).toHaveBeenCalledTimes(2);

      repoBProbe.resolve({
        name: "main",
        detached: false,
      });
      await flush();

      await triggerFocus();
      expect(gitGetCurrentBranch).toHaveBeenCalledTimes(3);
    } finally {
      rendered.unmount();
      restoreBrowserGlobals();
    }
  });

  test("ignores stale synced outcomes after the repo changes during branch refresh", async () => {
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();
    const refreshDeferred = Promise.withResolvers<void>();
    const setBranchSyncDegraded = mock((_workspaceId: string, _value: boolean) => {});

    workspaceHost.gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
    }));
    workspaceHost.gitGetBranches = mock(async () => {
      await refreshDeferred.promise;
      return [];
    });

    const rendered = render(
      <ProbeHarness
        activeRepoPath="/repo-a"
        isSwitchingWorkspace={false}
        isLoadingBranches={false}
        isSwitchingBranch={false}
        setBranchSyncDegraded={setBranchSyncDegraded}
      />,
      { wrapper: WorkspaceHostWrapper },
    );

    try {
      await triggerFocus();
      rendered.rerender(
        <ProbeHarness
          activeRepoPath="/repo-b"
          isSwitchingWorkspace={false}
          isLoadingBranches={false}
          isSwitchingBranch={false}
          setBranchSyncDegraded={setBranchSyncDegraded}
        />,
      );

      refreshDeferred.resolve();
      await flush();

      expect(setBranchSyncDegraded).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
      restoreBrowserGlobals();
    }
  });

  test("ignores stale refresh failures after the repo changes during branch refresh", async () => {
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();
    const refreshDeferred = Promise.withResolvers<void>();
    const setBranchSyncDegraded = mock((_workspaceId: string, _value: boolean) => {});

    workspaceHost.gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
    }));
    workspaceHost.gitGetBranches = mock(async () => {
      await refreshDeferred.promise;
      return [];
    });

    const rendered = render(
      <ProbeHarness
        activeRepoPath="/repo-a"
        isSwitchingWorkspace={false}
        isLoadingBranches={false}
        isSwitchingBranch={false}
        setBranchSyncDegraded={setBranchSyncDegraded}
      />,
      { wrapper: WorkspaceHostWrapper },
    );

    try {
      await triggerFocus();
      rendered.rerender(
        <ProbeHarness
          activeRepoPath="/repo-b"
          isSwitchingWorkspace={false}
          isLoadingBranches={false}
          isSwitchingBranch={false}
          setBranchSyncDegraded={setBranchSyncDegraded}
        />,
      );

      refreshDeferred.reject(new Error("refresh failed"));
      await flush();

      expect(setBranchSyncDegraded).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
      restoreBrowserGlobals();
    }
  });
});
