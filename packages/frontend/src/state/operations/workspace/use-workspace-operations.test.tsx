import { type RunnerWorkspaceRef, type WorkspaceRecord } from "@openducktor/contracts";
import { describe, expect, mock, spyOn, test } from "bun:test";
import {
  TEST_RUNNER_ID,
  testWorkspaceCheckout,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { useQuery } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { act, createElement, type PropsWithChildren, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { HostClient } from "@openducktor/host-client";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import type { ActiveWorkspace } from "@/types/state-slices";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useWorkspaceOperations } from "./use-workspace-operations";
import { createBrowserListenerHarness } from "./workspace-browser-test-utils";
import {
  createWorkspaceHostClient,
  flush,
  workspace,
  workspaceCatalog,
} from "./workspace-hook-test-fixtures";
import { WorkspaceHostProvider } from "./workspace-hook-test-utils";

const createHostWrapper = (hostClient: HostClient) => {
  return ({ children }: PropsWithChildren) => (
    <WorkspaceHostProvider host={hostClient}>{children}</WorkspaceHostProvider>
  );
};

type HookArgs = Parameters<typeof useWorkspaceOperations>[0];
type RepoHookArgs = {
  activeRepo: string | null;
  setActiveRepo: (repoPath: string | null) => void;
  clearTaskData?: () => void;
};

// The host gives one record object for a workspace until the record changes.
const workspacesByRepoPath = new Map<string, ActiveWorkspace>();

const createActiveWorkspace = (repoPath: string): ActiveWorkspace => {
  let workspace = workspacesByRepoPath.get(repoPath);
  if (workspace === undefined) {
    workspace = {
      workspaceId: repoPath.replace(/^\//, "").replaceAll("/", "-"),
      workspaceName: repoPath.split("/").filter(Boolean).at(-1) ?? "repo",
      checkouts: testWorkspaceRecordCheckouts(repoPath),
    };
    workspacesByRepoPath.set(repoPath, workspace);
  }
  return workspace;
};

const normalizeHookArgs = ({
  activeRepo,
  setActiveRepo,
  clearTaskData = () => {},
}: RepoHookArgs): HookArgs => ({
  activeWorkspace: activeRepo ? createActiveWorkspace(activeRepo) : null,
  setActiveWorkspace: (workspace) =>
    setActiveRepo(workspace?.checkouts[0]?.checkout?.repoPath ?? null),
  clearTaskData,
});

const createHookHarness = (
  initialArgs: RepoHookArgs,
  hostClient: HostClient = createWorkspaceHostClient(),
) => {
  const harness = createSharedHookHarness(useWorkspaceOperations, normalizeHookArgs(initialArgs), {
    wrapper: createHostWrapper(hostClient),
  });
  return {
    ...harness,
    updateArgs: (args: RepoHookArgs) => harness.update(normalizeHookArgs(args)),
  };
};

describe("use-workspace-operations", () => {
  test("refreshWorkspaces updates list and active repo", async () => {
    const setActiveRepo = mock(() => {});
    const workspaceCatalogGet = mock(async () =>
      workspaceCatalog({ openWorkspaces: [workspace("/repo-a"), workspace("/repo-b", true)] }),
    );

    const hostClient = createWorkspaceHostClient({ workspaceCatalogGet });

    const harness = createHookHarness(
      {
        activeRepo: null,
        setActiveRepo,
        clearTaskData: () => {},
      },
      hostClient,
    );

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.refreshWorkspaces();
      });
      await harness.waitFor((state) => state.workspaces.length === 2);

      expect(harness.getLatest().workspaces).toHaveLength(2);
      expect(setActiveRepo).toHaveBeenCalledWith("/repo-b");
    } finally {
      await harness.unmount();
    }
  });

  test("selectWorkspace keeps the cached settings snapshot for the next read", async () => {
    const setActiveRepo = mock(() => {});
    const clearTaskData = mock(() => {});
    const workspaceGetSettingsSnapshot = mock(async () => createSettingsSnapshotFixture());
    const hostClient = createWorkspaceHostClient({
      workspaceGetSettingsSnapshot,
      workspaceSelect: mock(async (): Promise<WorkspaceRecord> => workspace("/repo-a", true)),
      workspaceCatalogGet: mock(async () =>
        workspaceCatalog({ openWorkspaces: [workspace("/repo-old", true), workspace("/repo-a")] }),
      ),
    });
    let latest: ReturnType<typeof useWorkspaceOperations> | null = null;

    const SettingsSnapshotProbe = () => {
      useQuery(settingsSnapshotQueryOptions());
      return null;
    };

    const Harness = () => {
      latest = useWorkspaceOperations({
        ...normalizeHookArgs({ activeRepo: "/repo-old", setActiveRepo }),
        clearTaskData,
      });
      return createElement(SettingsSnapshotProbe);
    };

    const rendered = render(createElement(Harness), {
      wrapper: createHostWrapper(hostClient),
    });

    try {
      await waitFor(() => {
        expect(workspaceGetSettingsSnapshot).toHaveBeenCalledTimes(1);
      });

      if (!latest) {
        throw new Error("Hook not mounted");
      }

      await act(async () => {
        await latest?.selectWorkspace("repo-a");
      });
      await flush();

      expect(workspaceGetSettingsSnapshot).toHaveBeenCalledTimes(1);
    } finally {
      rendered.unmount();
    }
  });

  test("hydrates branches after switching between real repositories", async () => {
    const workspaceSelectDeferred = Promise.withResolvers<WorkspaceRecord>();
    let hasSelectedRepoA = false;
    const workspaceSelect = mock(async (): Promise<WorkspaceRecord> => {
      const selectedWorkspace = await workspaceSelectDeferred.promise;
      hasSelectedRepoA = true;
      return selectedWorkspace;
    });
    const workspaceCatalogGet = mock(async () =>
      workspaceCatalog({
        openWorkspaces: hasSelectedRepoA
          ? [workspace("/repo-old"), workspace("/repo-a", true)]
          : [workspace("/repo-old", true), workspace("/repo-a")],
      }),
    );
    const gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
    }));
    const gitGetBranches = mock(async () => [
      {
        name: "main",
        isCurrent: true,
        isRemote: false,
      },
      {
        name: "feature/repo-switch",
        isCurrent: false,
        isRemote: false,
      },
    ]);

    const hostClient = createWorkspaceHostClient({
      workspaceSelect,
      workspaceCatalogGet,
      gitGetCurrentBranch,
      gitGetBranches,
    });

    let latest: ReturnType<typeof useWorkspaceOperations> | null = null;
    let latestActiveRepo: string | null = null;

    const Harness = () => {
      const [activeWorkspace, setActiveWorkspace] = useState<ActiveWorkspace | null>(() =>
        createActiveWorkspace("/repo-old"),
      );
      const value = useWorkspaceOperations({
        activeWorkspace,
        setActiveWorkspace,
        clearTaskData: () => {},
      });
      const { refreshBranches } = value;
      const previousRepoRef = useRef(activeWorkspace?.checkouts[0]?.checkout?.repoPath ?? null);

      latest = value;
      latestActiveRepo = activeWorkspace?.checkouts[0]?.checkout?.repoPath ?? null;

      useEffect(() => {
        const activeRepo = activeWorkspace?.checkouts[0]?.checkout?.repoPath ?? null;
        if (previousRepoRef.current === activeRepo) {
          return;
        }

        previousRepoRef.current = activeRepo;

        if (!activeRepo) {
          return;
        }

        void refreshBranches();
      }, [activeWorkspace, refreshBranches]);

      return null;
    };

    let unmount = () => {};

    try {
      await act(async () => {
        const rendered = render(createElement(Harness), {
          wrapper: createHostWrapper(hostClient),
        });
        unmount = rendered.unmount;
      });
      await flush();

      if (!latest) {
        throw new Error("Hook not mounted");
      }

      const latestValueBeforeSelect: ReturnType<typeof useWorkspaceOperations> = latest;

      let selectPromise: Promise<void> | null = null;
      await act(async () => {
        selectPromise = latestValueBeforeSelect.selectWorkspace("repo-a");
      });
      await flush();

      expect(latestActiveRepo === "/repo-old").toBe(true);
      expect(gitGetCurrentBranch).not.toHaveBeenCalled();
      expect(gitGetBranches).not.toHaveBeenCalled();

      if (!selectPromise) {
        throw new Error("selectWorkspace promise was not captured");
      }

      await act(async () => {
        workspaceSelectDeferred.resolve(workspace("/repo-a", true));
        await selectPromise;
      });
      await flush();

      const currentActiveRepo: string | null = latestActiveRepo;
      expect(currentActiveRepo === "/repo-a").toBe(true);
      expect(gitGetCurrentBranch).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo-a",
      });
      expect(gitGetBranches).toHaveBeenCalledWith(testWorkspaceCheckout("/repo-a", "repo-a"));
      expect(workspaceCatalogGet).toHaveBeenCalled();

      if (!latest) {
        throw new Error("Hook not mounted");
      }

      const latestValue: ReturnType<typeof useWorkspaceOperations> = latest;

      expect(latestValue.activeBranch).toEqual({
        name: "main",
        detached: false,
      });
      expect(latestValue.branches).toEqual([
        {
          name: "main",
          isCurrent: true,
          isRemote: false,
        },
        {
          name: "feature/repo-switch",
          isCurrent: false,
          isRemote: false,
        },
      ]);
    } finally {
      workspaceSelectDeferred.resolve(workspace("/repo-a", true));
      unmount();
    }
  });

  test("preserves current repo branch state when workspace selection fails", async () => {
    const setActiveRepo = mock(() => {});
    const clearTaskData = mock(() => {});
    const workspaceSelect = mock(async (): Promise<WorkspaceRecord> => {
      throw new Error("workspace switch failed");
    });
    const gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
    }));
    const gitGetBranches = mock(async () => [
      {
        name: "main",
        isCurrent: true,
        isRemote: false,
      },
      {
        name: "feature/current-repo",
        isCurrent: false,
        isRemote: false,
      },
    ]);

    const hostClient = createWorkspaceHostClient({
      workspaceSelect,
      gitGetCurrentBranch,
      gitGetBranches,
    });

    const toastError = spyOn(toast, "error").mockImplementation(() => "");

    const harness = createHookHarness(
      {
        activeRepo: "/repo-old",
        setActiveRepo,
        clearTaskData,
      },
      hostClient,
    );

    try {
      await harness.mount();

      await harness.run(async (value) => {
        await value.refreshBranches();
      });
      await harness.waitFor((value) => value.activeBranch?.name === "main");

      expect(harness.getLatest().activeBranch).toEqual({
        name: "main",
        detached: false,
      });

      let thrown: Error | null = null;
      await harness.run(async (value) => {
        try {
          await value.selectWorkspace("repo-a");
        } catch (cause) {
          if (!(cause instanceof Error)) {
            throw new Error("Expected workspace selection to reject with Error.", { cause });
          }
          thrown = cause;
        }
      });

      expect(thrown).toBeInstanceOf(Error);
      expect(workspaceSelect).toHaveBeenCalledWith("repo-a");
      expect(setActiveRepo).not.toHaveBeenCalledWith("/repo-a");
      expect(clearTaskData).not.toHaveBeenCalled();
      expect(harness.getLatest().activeBranch).toEqual({
        name: "main",
        detached: false,
      });
      expect(harness.getLatest().branches).toEqual([
        {
          name: "main",
          isCurrent: true,
          isRemote: false,
        },
        {
          name: "feature/current-repo",
          isCurrent: false,
          isRemote: false,
        },
      ]);
      expect(toastError).toHaveBeenCalledWith("Failed to switch repository", {
        description: "workspace switch failed",
      });
    } finally {
      await harness.unmount();
      toastError.mockRestore();
    }
  });

  test("keeps switched repo active when the workspace list read fails", async () => {
    const workspaceSelect = mock(async (): Promise<WorkspaceRecord> => workspace("/repo-a", true));
    const workspaceList = mock(async (): Promise<WorkspaceRecord[]> => {
      throw new Error("workspace list failed");
    });
    const gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
    }));
    const gitGetBranches = mock(async () => [
      {
        name: "main",
        isCurrent: true,
        isRemote: false,
      },
      {
        name: "feature/repo-switch",
        isCurrent: false,
        isRemote: false,
      },
    ]);

    const hostClient = createWorkspaceHostClient({
      workspaceSelect,
      workspaceList,
      gitGetCurrentBranch,
      gitGetBranches,
    });

    const toastError = spyOn(toast, "error").mockImplementation(() => "");

    let latest: ReturnType<typeof useWorkspaceOperations> | null = null;
    let latestActiveRepo: string | null = null;

    const Harness = () => {
      const [activeWorkspace, setActiveWorkspace] = useState<ActiveWorkspace | null>(() =>
        createActiveWorkspace("/repo-old"),
      );
      const value = useWorkspaceOperations({
        activeWorkspace,
        setActiveWorkspace,
        clearTaskData: () => {},
      });
      const { refreshBranches } = value;
      const previousRepoRef = useRef(activeWorkspace?.checkouts[0]?.checkout?.repoPath ?? null);
      const hasSeededWorkspacesRef = useRef(false);

      latest = value;
      latestActiveRepo = activeWorkspace?.checkouts[0]?.checkout?.repoPath ?? null;

      useEffect(() => {
        if (hasSeededWorkspacesRef.current) {
          return;
        }

        hasSeededWorkspacesRef.current = true;
        value.applyWorkspaceRecords([workspace("/repo-old", true), workspace("/repo-a", false)]);
      }, [value]);

      useEffect(() => {
        const activeRepo = activeWorkspace?.checkouts[0]?.checkout?.repoPath ?? null;
        if (previousRepoRef.current === activeRepo) {
          return;
        }

        previousRepoRef.current = activeRepo;

        if (!activeRepo) {
          return;
        }

        void refreshBranches();
      }, [activeWorkspace, refreshBranches]);

      return null;
    };

    let unmount = () => {};

    try {
      await act(async () => {
        const rendered = render(createElement(Harness), {
          wrapper: createHostWrapper(hostClient),
        });
        unmount = rendered.unmount;
      });
      await flush();

      if (!latest) {
        throw new Error("Hook not mounted");
      }

      const latestValueBeforeSelect: ReturnType<typeof useWorkspaceOperations> = latest;
      await act(async () => {
        await latestValueBeforeSelect.selectWorkspace("repo-a");
      });
      await flush();

      expect(latestActiveRepo === "/repo-a").toBe(true);
      expect(gitGetCurrentBranch).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo-a",
      });
      expect(gitGetBranches).toHaveBeenCalledWith(testWorkspaceCheckout("/repo-a", "repo-a"));
      expect(workspaceList).not.toHaveBeenCalled();

      if (!latest) {
        throw new Error("Hook not mounted");
      }

      const latestValue: ReturnType<typeof useWorkspaceOperations> = latest;
      expect(latestValue.activeBranch).toEqual({
        name: "main",
        detached: false,
      });
      expect(latestValue.branches).toEqual([
        {
          name: "main",
          isCurrent: true,
          isRemote: false,
        },
        {
          name: "feature/repo-switch",
          isCurrent: false,
          isRemote: false,
        },
      ]);
      expect(latestValue.workspaces).toEqual([
        workspace("/repo-old", false),
        workspace("/repo-a", true),
      ]);
    } finally {
      unmount();
      toastError.mockRestore();
    }
  });

  test("keeps branch probe listeners mounted while branch loading and switching flags change", async () => {
    const setActiveRepo = mock(() => {});
    const {
      addWindowEventListener,
      removeWindowEventListener,
      addDocumentEventListener,
      removeDocumentEventListener,
      restoreBrowserGlobals,
    } = createBrowserListenerHarness();

    const gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
    }));
    const gitGetBranches = mock(async () => [
      {
        name: "main",
        isCurrent: true,
        isRemote: false,
      },
      {
        name: "feature",
        isCurrent: false,
        isRemote: false,
      },
    ]);
    const gitSwitchBranch = mock(async (_checkout: RunnerWorkspaceRef, branchName: string) => ({
      name: branchName,
      detached: false,
    }));

    const hostClient = createWorkspaceHostClient({
      gitGetCurrentBranch,
      gitGetBranches,
      gitSwitchBranch,
    });

    const harness = createHookHarness(
      {
        activeRepo: "/repo-a",
        setActiveRepo,
        clearTaskData: () => {},
      },
      hostClient,
    );

    try {
      await harness.mount();
      expect(addWindowEventListener.mock.calls.filter(([event]) => event === "focus")).toHaveLength(
        1,
      );
      expect(
        addDocumentEventListener.mock.calls.filter(([event]) => event === "visibilitychange"),
      ).toHaveLength(1);

      await harness.run(async (value) => {
        await value.refreshBranches();
      });
      await harness.run(async (value) => {
        await value.switchBranch("feature");
      });

      expect(addWindowEventListener.mock.calls.filter(([event]) => event === "focus")).toHaveLength(
        1,
      );
      expect(
        addDocumentEventListener.mock.calls.filter(([event]) => event === "visibilitychange"),
      ).toHaveLength(1);
      expect(removeWindowEventListener).not.toHaveBeenCalled();
      expect(removeDocumentEventListener).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
      await waitFor(() => {
        expect(
          removeWindowEventListener.mock.calls.filter(([event]) => event === "focus"),
        ).toHaveLength(1);
        expect(
          removeDocumentEventListener.mock.calls.filter(([event]) => event === "visibilitychange"),
        ).toHaveLength(1);
      });

      restoreBrowserGlobals();
    }
  });

  test("marks branch sync degraded and throttles repeated probe failure toasts", async () => {
    const setActiveRepo = mock(() => {});
    let probeFailureCount = 0;
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();

    const gitGetCurrentBranch = mock(async () => {
      probeFailureCount += 1;
      throw new Error(`permission denied while reading branch (${probeFailureCount})`);
    });

    const hostClient = createWorkspaceHostClient({ gitGetCurrentBranch });

    const toastError = spyOn(toast, "error").mockImplementation(() => "");

    const harness = createHookHarness(
      {
        activeRepo: "/repo-a",
        setActiveRepo,
        clearTaskData: () => {},
      },
      hostClient,
    );

    try {
      await harness.mount();
      await triggerFocus();

      expect(harness.getLatest().branchSyncDegraded).toBe(true);
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(toastError).toHaveBeenCalledWith("Branch sync probe degraded", {
        description: "[current_branch_probe] permission denied while reading branch (1)",
      });

      await triggerFocus();

      expect(harness.getLatest().branchSyncDegraded).toBe(true);
      expect(toastError).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
      toastError.mockRestore();
      restoreBrowserGlobals();
    }
  });

  test("clears degraded branch sync state after a successful probe", async () => {
    const setActiveRepo = mock(() => {});
    let shouldFailProbe = true;
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();

    const gitGetCurrentBranch = mock(async () => {
      if (shouldFailProbe) {
        throw new Error("git probe failed");
      }
      return {
        name: "main",
        detached: false,
      };
    });
    const gitGetBranches = mock(async () => [
      {
        name: "main",
        isCurrent: true,
        isRemote: false,
      },
    ]);

    const hostClient = createWorkspaceHostClient({
      gitGetCurrentBranch,
      gitGetBranches,
    });

    const harness = createHookHarness(
      {
        activeRepo: "/repo-a",
        setActiveRepo,
        clearTaskData: () => {},
      },
      hostClient,
    );

    try {
      await harness.mount();
      await triggerFocus();

      expect(harness.getLatest().branchSyncDegraded).toBe(true);

      shouldFailProbe = false;
      await triggerFocus();

      expect(harness.getLatest().branchSyncDegraded).toBe(false);
    } finally {
      await harness.unmount();
      restoreBrowserGlobals();
    }
  });

  test("marks branch sync degraded when refresh after branch identity change fails", async () => {
    const setActiveRepo = mock(() => {});
    let currentBranchCallCount = 0;
    let branchesCallCount = 0;
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();

    const gitGetCurrentBranch = mock(async () => {
      currentBranchCallCount += 1;
      return {
        name: currentBranchCallCount === 1 ? "main" : "feature/probe",
        detached: false,
      };
    });
    const gitGetBranches = mock(async () => {
      branchesCallCount += 1;
      if (branchesCallCount === 1) {
        return [
          {
            name: "main",
            isCurrent: true,
            isRemote: false,
          },
          {
            name: "feature/probe",
            isCurrent: false,
            isRemote: false,
          },
        ];
      }

      throw new Error("git branches load failed");
    });

    const hostClient = createWorkspaceHostClient({
      gitGetCurrentBranch,
      gitGetBranches,
    });

    const toastError = spyOn(toast, "error").mockImplementation(() => "");

    const harness = createHookHarness(
      {
        activeRepo: "/repo-a",
        setActiveRepo,
        clearTaskData: () => {},
      },
      hostClient,
    );

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.refreshBranches();
      });
      await triggerFocus();

      expect(gitGetCurrentBranch).toHaveBeenCalledTimes(2);
      expect(harness.getLatest().branchSyncDegraded).toBe(true);
      expect(toastError).toHaveBeenCalledWith("Branch sync probe degraded", {
        description: "[branch_refresh] git branches load failed",
      });
    } finally {
      await harness.unmount();
      toastError.mockRestore();
      restoreBrowserGlobals();
    }
  });

  test("clears branch cache and degraded state on active repository change", async () => {
    const setActiveRepo = mock(() => {});
    const { triggerFocus, restoreBrowserGlobals } = createBrowserListenerHarness();

    const gitGetCurrentBranch = mock(async () => {
      throw new Error("permission denied while reading branch");
    });

    const hostClient = createWorkspaceHostClient({ gitGetCurrentBranch });

    const harness = createHookHarness(
      {
        activeRepo: "/repo-a",
        setActiveRepo,
        clearTaskData: () => {},
      },
      hostClient,
    );

    try {
      await harness.mount();
      await triggerFocus();

      expect(harness.getLatest().branchSyncDegraded).toBe(true);

      await harness.updateArgs({
        activeRepo: "/repo-b",
        setActiveRepo,
        clearTaskData: () => {},
      });

      expect(harness.getLatest().branchSyncDegraded).toBe(false);
      expect(harness.getLatest().activeBranch).toBeNull();
      expect(harness.getLatest().branches).toHaveLength(0);
    } finally {
      await harness.unmount();
      restoreBrowserGlobals();
    }
  });
});
