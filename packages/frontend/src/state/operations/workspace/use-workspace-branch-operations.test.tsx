import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { GitBranch, GitCurrentBranch, RunnerWorkspaceRef } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { QueryObserver } from "@tanstack/react-query";
import { type PropsWithChildren, useMemo } from "react";
import { toast } from "sonner";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  filesystemQueryKeys,
  workspaceFileTreeQueryOptions,
} from "@openducktor/frontend-core/queries/filesystem";
import { gitQueryKeys } from "@openducktor/frontend-core/queries/git";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import {
  TEST_RUNNER_ID,
  seedTestRunner,
  testRunnersList,
  testRunnerWorkspace,
  testWorkspaceCheckout,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  WorkspaceCheckoutMissingError,
  workspaceCheckoutMissingMessage,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { ActiveWorkspace } from "@/types/state-slices";
import { useWorkspaceBranchOperations } from "./use-workspace-branch-operations";
import { QueryProvider } from "@/test-utils/query-provider";
import { createWorkspaceHostClient, flush } from "./workspace-hook-test-fixtures";

let workspaceHost = createWorkspaceHostClient();

beforeEach(() => {
  workspaceHost = createWorkspaceHostClient();
});

/** The workspace of a test repository folder: its ID is the folder name. */
const workspaceIdOf = (repoPath: string): string => repoPath.replace(/^\//, "");
const checkoutOf = (repoPath: string) => testWorkspaceCheckout(repoPath, workspaceIdOf(repoPath));
/** The repository folder of the workspace that a host command names. */
const pathOf = ({ workspaceId }: RunnerWorkspaceRef): string => `/${workspaceId}`;

type BranchHarnessArgs = {
  activeRepo: string | null;
  checkouts?: ActiveWorkspace["checkouts"];
};

const createBranchHarness = (initialArgs: BranchHarnessArgs, client: Partial<HostClient> = {}) => {
  // The connection uses `workspaceHost` itself, so a test can replace a command after it mounts.
  const connection = createTestClientConnection({
    host: { ...createTestHostConnection(), client: Object.assign(workspaceHost, client) },
  });
  seedTestRunner(connection.queryClient);
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryProvider connection={connection}>{children}</QueryProvider>
  );

  const useBranchOperations = ({ activeRepo, checkouts }: BranchHarnessArgs) => {
    const activeWorkspace = useMemo(
      (): ActiveWorkspace | null =>
        activeRepo === null
          ? null
          : {
              workspaceId: workspaceIdOf(activeRepo),
              workspaceName: workspaceIdOf(activeRepo),
              checkouts: checkouts ?? testWorkspaceRecordCheckouts(activeRepo),
            },
      [activeRepo, checkouts],
    );
    return useWorkspaceBranchOperations({
      activeWorkspace,
      updateBranchSyncDegradedForWorkspace: () => {},
    });
  };

  const harness = createHookHarness(useBranchOperations, initialArgs, { wrapper });
  return {
    ...harness,
    updateArgs: harness.update,
    getQueryClient: () => connection.queryClient,
    runnerSelection: connection.runnerSelection,
  };
};

describe("use-workspace-branch-operations", () => {
  test("reports a workspace without a checkout and reads no branches", async () => {
    const read = mock(async (): Promise<GitCurrentBranch> => ({ name: "main", detached: false }));
    workspaceHost.gitGetCurrentBranch = read;
    const toastError = spyOn(toast, "error").mockImplementation(() => "");
    const harness = createBranchHarness({ activeRepo: "/repo-a", checkouts: [] });
    try {
      await harness.mount();
      await harness.run((value) => value.refreshBranches(false));
      expect(toastError).not.toHaveBeenCalled();
      const failures: Error[] = [];
      await harness.run(async (value) => {
        await value.refreshBranches().catch((cause: Error) => {
          failures.push(cause);
        });
      });
      expect(failures).toHaveLength(1);
      expect(failures[0]).toBeInstanceOf(WorkspaceCheckoutMissingError);
      expect(toastError).toHaveBeenCalledWith("Branch data unavailable", {
        description: workspaceCheckoutMissingMessage("repo-a"),
      });
      expect(read).not.toHaveBeenCalled();
    } finally {
      toastError.mockRestore();
      await harness.unmount();
    }
  });
  test("shows the cached branch on return and reads an external change within the stale time", async () => {
    let branch = "main";
    const pending = Promise.withResolvers<GitCurrentBranch>();
    const read = mock(async (): Promise<GitCurrentBranch> => ({ name: branch, detached: false }));
    workspaceHost.gitGetCurrentBranch = read;
    workspaceHost.gitGetBranches = mock(async () => [
      { name: branch, isCurrent: true, isRemote: false },
    ]);
    const harness = createBranchHarness({ activeRepo: "/repo-a" });
    try {
      await harness.mount();
      await harness.run((value) => value.refreshBranches());
      await harness.waitFor((value) => value.activeBranch?.name === "main");
      read.mockImplementationOnce(() => pending.promise);
      await harness.run((value) => {
        void value.refreshBranches();
      });
      await harness.updateArgs({ activeRepo: "/repo-b" });
      expect(harness.getLatest().activeBranch).toBeNull();
      await harness.run((value) => value.refreshBranches());
      branch = "feature";
      await harness.updateArgs({ activeRepo: "/repo-a" });
      expect(harness.getLatest().activeBranch?.name).toBe("main");
      expect(harness.getLatest().branches.map((entry) => entry.name)).toEqual(["main"]);
      expect(harness.getLatest().isLoadingBranches).toBe(false);
      let refresh: Promise<void> | undefined;
      await harness.run((value) => {
        refresh = value.refreshBranches();
      });
      expect(read).toHaveBeenCalledTimes(4);
      pending.resolve({ name: "main", detached: false });
      await refresh;
      await harness.waitFor((value) => value.activeBranch?.name === "feature");
      expect(harness.getLatest().branches.map((entry) => entry.name)).toEqual(["feature"]);
    } finally {
      pending.resolve({ name: "main", detached: false });
      await harness.unmount();
    }
  });
  test("completes a branch switch while the old explorer is active", async () => {
    let branch = "main";
    workspaceHost.gitGetCurrentBranch = mock(async () => ({ name: branch, detached: false }));
    workspaceHost.gitGetBranches = mock(async () => [
      { name: branch, isCurrent: true, isRemote: false },
    ]);
    workspaceHost.gitSwitchBranch = mock(async () => {
      branch = "feature";
      return { name: branch, detached: false };
    });
    const reads: string[] = [];
    const harness = createBranchHarness(
      { activeRepo: "/repo-a" },
      {
        filesystemRefreshTree: async () => {
          reads.push(branch);
          return {
            kind: "snapshot",
            rootPath: "/repo-a",
            context: {
              rootPath: "/repo-a",
              gitDirectory: "/repo-a/.git",
              branch,
              head: branch,
              targetBranch: null,
              targetRevision: null,
              indexVersion: "index",
              sparsePolicy: "policy",
            },
            cursor: { viewId: branch, revision: 0 },
            entries: [],
          };
        },
      },
    );
    let stop: (() => void) | undefined;
    try {
      await harness.mount();
      await harness.run((value) => value.refreshBranches());
      const client = harness.getQueryClient();
      const options = workspaceFileTreeQueryOptions(TEST_RUNNER_ID, "/repo-a", null, "main");
      await client.fetchQuery(options);
      stop = new QueryObserver(client, { ...options, refetchOnMount: false }).subscribe(() => {});
      await harness.run((value) => value.switchBranch("feature"));
      expect(harness.getLatest().activeBranch?.name).toBe("feature");
      expect(harness.getLatest().branches).toEqual([
        { name: "feature", isCurrent: true, isRemote: false },
      ]);
      expect(reads).toEqual(["main"]);
      expect(client.getQueryData(options.queryKey)).toBeUndefined();
    } finally {
      stop?.();
      await harness.unmount();
    }
  });
  test("switching the root branch clears its tree and leaves other worktrees alone", async () => {
    workspaceHost.gitGetCurrentBranch = mock(async () => ({ name: "main", detached: false }));
    workspaceHost.gitGetBranches = mock(async () => [
      { name: "main", isCurrent: false, isRemote: false },
      { name: "feature", isCurrent: true, isRemote: false },
    ]);
    workspaceHost.gitSwitchBranch = mock(async () => ({ name: "feature", detached: false }));
    const harness = createBranchHarness({ activeRepo: "/repo-a" });
    try {
      await harness.mount();
      await harness.run((value) => value.refreshBranches());
      const client = harness.getQueryClient();
      const rootGit = gitQueryKeys.comparisonTarget(
        testRunnerWorkspace("repo-a"),
        "/repo-a",
        { branch: "@{upstream}" },
        "main",
      );
      const worktreeGit = gitQueryKeys.comparisonTarget(
        testRunnerWorkspace("repo-a"),
        "/worktree",
        { branch: "main" },
        "",
      );
      const rootTree = filesystemQueryKeys.tree(TEST_RUNNER_ID, "/repo-a");
      const worktreeTree = filesystemQueryKeys.tree(TEST_RUNNER_ID, "/worktree");
      for (const key of [rootGit, worktreeGit, rootTree, worktreeTree])
        client.setQueryData<unknown>(key, {});

      await harness.run((value) => value.switchBranch("feature"));

      expect(client.getQueryState(rootGit)?.isInvalidated).toBe(true);
      expect(client.getQueryState(rootTree)).toBeUndefined();
      expect(client.getQueryState(worktreeGit)?.isInvalidated).toBe(false);
      expect(client.getQueryState(worktreeTree)?.isInvalidated).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("shows loading only while an uncached first load is pending", async () => {
    const currentBranchDeferred = Promise.withResolvers<{ name: string; detached: boolean }>();
    const branchesDeferred = Promise.withResolvers<GitBranch[]>();
    workspaceHost.gitGetCurrentBranch = mock(async () => currentBranchDeferred.promise);
    workspaceHost.gitGetBranches = mock(async () => branchesDeferred.promise);
    const harness = createBranchHarness({ activeRepo: "/repo-a" });

    try {
      await harness.mount();
      let refresh: Promise<void> | undefined;
      await harness.run((value) => {
        refresh = value.refreshBranches();
      });
      await harness.run(flush);

      expect(harness.getLatest().activeBranch).toBeNull();
      expect(harness.getLatest().branches).toHaveLength(0);
      expect(harness.getLatest().isLoadingBranches).toBe(true);

      await harness.run(async () => {
        currentBranchDeferred.resolve({ name: "main", detached: false });
        branchesDeferred.resolve([{ name: "main", isCurrent: true, isRemote: false }]);
        await refresh;
        await flush();
      });

      expect(harness.getLatest().isLoadingBranches).toBe(false);
    } finally {
      currentBranchDeferred.resolve({ name: "main", detached: false });
      branchesDeferred.resolve([]);
      await harness.unmount();
    }
  });

  test("refreshes cached branch membership when the current branch is unchanged", async () => {
    const currentBranch: GitCurrentBranch = {
      name: "main",
      detached: false,
      revision: "abc123",
    };
    const initialBranches: GitBranch[] = [{ name: "main", isCurrent: true, isRemote: false }];
    const changedBranches: GitBranch[] = [
      { name: "main", isCurrent: true, isRemote: false },
      { name: "feature/external", isCurrent: false, isRemote: false },
    ];
    workspaceHost.gitGetCurrentBranch = mock(async () => currentBranch);
    const gitGetBranches = mock(async () => changedBranches);
    gitGetBranches.mockImplementationOnce(async () => initialBranches);
    workspaceHost.gitGetBranches = gitGetBranches;
    const harness = createBranchHarness({ activeRepo: "/repo-a" });

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.refreshBranches();
      });
      await harness.waitFor((value) => value.branches.length === initialBranches.length);

      expect(harness.getLatest().branches).toEqual(initialBranches);

      await harness.run(async (value) => {
        await value.refreshBranches();
      });
      await harness.waitFor((value) => value.branches.length === changedBranches.length);

      expect(harness.getLatest().activeBranch).toEqual(currentBranch);
      expect(harness.getLatest().branches).toEqual(changedBranches);
      expect(gitGetBranches).toHaveBeenCalledTimes(2);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps cached branch data visible during a refresh", async () => {
    const currentBranchDeferred = Promise.withResolvers<{ name: string; detached: boolean }>();
    const branchesDeferred = Promise.withResolvers<GitBranch[]>();
    const gitGetCurrentBranch = mock(async () => ({ name: "main", detached: false }));
    gitGetCurrentBranch.mockImplementationOnce(async () => ({ name: "main", detached: false }));
    gitGetCurrentBranch.mockImplementationOnce(async () => currentBranchDeferred.promise);
    const initialBranches = [
      {
        name: "main",
        isCurrent: true,
        isRemote: false,
      },
    ];
    const gitGetBranches = mock(async () => initialBranches);
    gitGetBranches.mockImplementationOnce(async () => initialBranches);
    gitGetBranches.mockImplementationOnce(async () => branchesDeferred.promise);
    workspaceHost.gitGetCurrentBranch = gitGetCurrentBranch;
    workspaceHost.gitGetBranches = gitGetBranches;

    const harness = createBranchHarness({
      activeRepo: "/repo-a",
    });

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.refreshBranches();
      });

      let refresh: Promise<void> | undefined;
      await harness.run((value) => {
        refresh = value.refreshBranches();
      });
      await harness.run(flush);

      expect(harness.getLatest().activeBranch).toEqual({
        name: "main",
        detached: false,
      });
      expect(harness.getLatest().branches).toEqual(initialBranches);
      expect(harness.getLatest().isLoadingBranches).toBe(false);

      await harness.run(async () => {
        currentBranchDeferred.resolve({ name: "develop", detached: false });
        branchesDeferred.resolve([
          {
            name: "develop",
            isCurrent: true,
            isRemote: false,
          },
        ]);
        await refresh;
        await flush();
      });

      expect(harness.getLatest().activeBranch?.name).toBe("develop");
    } finally {
      currentBranchDeferred.resolve({ name: "develop", detached: false });
      branchesDeferred.resolve([]);
      await harness.unmount();
    }
  });

  test("keeps a successful branch switch authoritative over an older refresh", async () => {
    const currentBranchDeferred = Promise.withResolvers<{ name: string; detached: boolean }>();
    const branchesDeferred = Promise.withResolvers<GitBranch[]>();
    const mainBranches = [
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
    ];
    const featureBranches = [
      {
        name: "main",
        isCurrent: false,
        isRemote: false,
      },
      {
        name: "feature",
        isCurrent: true,
        isRemote: false,
      },
    ];
    const gitGetCurrentBranch = mock(async () => ({ name: "main", detached: false }));
    gitGetCurrentBranch.mockImplementationOnce(async () => ({ name: "main", detached: false }));
    gitGetCurrentBranch.mockImplementationOnce(async () => currentBranchDeferred.promise);
    const gitGetBranches = mock(async () => featureBranches);
    gitGetBranches.mockImplementationOnce(async () => mainBranches);
    gitGetBranches.mockImplementationOnce(async () => branchesDeferred.promise);
    gitGetBranches.mockImplementationOnce(async () => featureBranches);
    workspaceHost.gitGetCurrentBranch = gitGetCurrentBranch;
    workspaceHost.gitGetBranches = gitGetBranches;
    workspaceHost.gitSwitchBranch = mock(async () => ({
      name: "feature",
      detached: false,
    }));

    const harness = createBranchHarness({ activeRepo: "/repo-a" });

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.refreshBranches();
      });

      let refresh: Promise<void> | undefined;
      await harness.run((value) => {
        refresh = value.refreshBranches();
      });
      await harness.run(flush);

      let branchSwitch: Promise<void> | undefined;
      await harness.run((value) => {
        branchSwitch = value.switchBranch("feature");
      });
      await harness.run(flush);

      await harness.run(async () => {
        await Promise.all([refresh, branchSwitch]);
        await flush();
      });
      await harness.run(async () => {
        currentBranchDeferred.resolve({ name: "main", detached: false });
        branchesDeferred.resolve(mainBranches);
        await flush();
      });

      expect(
        harness
          .getQueryClient()
          .getQueryData<GitCurrentBranch>(gitQueryKeys.currentBranch(checkoutOf("/repo-a"))),
      ).toEqual({
        name: "feature",
        detached: false,
      });
      expect(
        harness
          .getQueryClient()
          .getQueryData<GitBranch[]>(gitQueryKeys.branches(checkoutOf("/repo-a"))),
      ).toEqual(featureBranches);
    } finally {
      currentBranchDeferred.resolve({ name: "main", detached: false });
      branchesDeferred.resolve(mainBranches);
      await harness.unmount();
    }
  });

  test("clears switching state when a cached refresh overlaps a branch switch", async () => {
    const switchDeferred = Promise.withResolvers<GitCurrentBranch>();
    const mainBranches: GitBranch[] = [
      { name: "main", isCurrent: true, isRemote: false },
      { name: "feature", isCurrent: false, isRemote: false },
    ];
    const featureBranches: GitBranch[] = [
      { name: "main", isCurrent: false, isRemote: false },
      { name: "feature", isCurrent: true, isRemote: false },
    ];
    workspaceHost.gitGetCurrentBranch = mock(async () => ({ name: "main", detached: false }));
    const gitGetBranches = mock(async () => featureBranches);
    gitGetBranches.mockImplementationOnce(async () => mainBranches);
    workspaceHost.gitGetBranches = gitGetBranches;
    workspaceHost.gitSwitchBranch = mock(async () => switchDeferred.promise);
    const harness = createBranchHarness({ activeRepo: "/repo-a" });

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.refreshBranches();
      });

      let branchSwitch: Promise<void> | undefined;
      await harness.run((value) => {
        branchSwitch = value.switchBranch("feature");
      });
      await harness.run(flush);
      expect(harness.getLatest().isSwitchingBranch).toBe(true);

      await harness.run(async (value) => {
        await value.refreshBranches();
      });

      await harness.run(async () => {
        switchDeferred.resolve({ name: "feature", detached: false });
        await branchSwitch;
        await flush();
      });

      expect(harness.getLatest().isSwitchingBranch).toBe(false);
      expect(
        harness
          .getQueryClient()
          .getQueryData<GitCurrentBranch>(gitQueryKeys.currentBranch(checkoutOf("/repo-a"))),
      ).toEqual({ name: "feature", detached: false });
    } finally {
      switchDeferred.resolve({ name: "feature", detached: false });
      await harness.unmount();
    }
  });

  test("updates an inactive repository cache after its branch switch succeeds", async () => {
    const switchDeferred = Promise.withResolvers<GitCurrentBranch>();
    const mainBranches: GitBranch[] = [
      { name: "main", isCurrent: true, isRemote: false },
      { name: "feature", isCurrent: false, isRemote: false },
    ];
    const featureBranches: GitBranch[] = [
      { name: "main", isCurrent: false, isRemote: false },
      { name: "feature", isCurrent: true, isRemote: false },
    ];
    workspaceHost.gitGetCurrentBranch = mock(async () => ({ name: "main", detached: false }));
    const gitGetBranches = mock(async () => featureBranches);
    gitGetBranches.mockImplementationOnce(async () => mainBranches);
    workspaceHost.gitGetBranches = gitGetBranches;
    workspaceHost.gitSwitchBranch = mock(async () => switchDeferred.promise);
    const harness = createBranchHarness({ activeRepo: "/repo-a" });

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.refreshBranches();
      });

      let branchSwitch: Promise<void> | undefined;
      await harness.run((value) => {
        branchSwitch = value.switchBranch("feature");
        value.clearBranchData("repo-a");
      });
      await harness.updateArgs({ activeRepo: "/repo-b" });

      await harness.run(async () => {
        switchDeferred.resolve({ name: "feature", detached: false });
        await branchSwitch;
        await flush();
      });

      expect(
        harness
          .getQueryClient()
          .getQueryData<GitCurrentBranch>(gitQueryKeys.currentBranch(checkoutOf("/repo-a"))),
      ).toEqual({ name: "feature", detached: false });
      expect(
        harness
          .getQueryClient()
          .getQueryData<GitBranch[]>(gitQueryKeys.branches(checkoutOf("/repo-a"))),
      ).toEqual(featureBranches);
    } finally {
      switchDeferred.resolve({ name: "feature", detached: false });
      await harness.unmount();
    }
  });

  test("a pending switch on one runner does not lock or change another checkout of the workspace", async () => {
    const remote = crypto.randomUUID();
    const list = testRunnersList();
    list.runners.push({ ...list.runners[0]!, runnerId: remote, kind: "remote" });
    const checkouts = testWorkspaceRecordCheckouts("/repo-a");
    checkouts.push({ ...checkouts[0]!, runnerId: remote });
    const local = Promise.withResolvers<GitCurrentBranch>();
    const onLocalSwitch = mock(() => {});
    const gitSwitchBranch = mock(async ({ runnerId }: RunnerWorkspaceRef, name: string) =>
      runnerId === remote ? { name, detached: false } : local.promise,
    );
    const harness = createBranchHarness(
      { activeRepo: "/repo-a", checkouts },
      { gitSwitchBranch, gitGetBranches: async () => [] },
    );
    harness.getQueryClient().setQueryData(runnerQueryKeys.list, list);
    harness.runnerSelection.select("repo-a", TEST_RUNNER_ID);
    try {
      await harness.mount();
      let pending: Promise<void[]>;
      await harness.run((value) => {
        pending = Promise.all([
          value.switchBranch("local", onLocalSwitch),
          value.switchBranch("duplicate"),
        ]);
      });
      expect(harness.getLatest().isSwitchingBranch).toBe(true);
      await harness.run(() => harness.runnerSelection.select("repo-a", remote));
      expect(harness.getLatest().isSwitchingBranch).toBe(false);
      await harness.run((value) => value.switchBranch("remote"));
      await harness.run(async () => {
        local.resolve({ name: "local", detached: false });
        await pending;
      });
      expect(gitSwitchBranch).toHaveBeenCalledTimes(2);
      expect(onLocalSwitch).not.toHaveBeenCalled();
      expect(harness.getLatest().activeBranch?.name).toBe("remote");
    } finally {
      local.resolve({ name: "local", detached: false });
      await harness.unmount();
    }
  });

  test("keeps each repository locked while its branch switch is pending", async () => {
    const repoASwitch = Promise.withResolvers<GitCurrentBranch>();
    const repoBSwitch = Promise.withResolvers<GitCurrentBranch>();
    const gitSwitchBranch = mock(async (ref: RunnerWorkspaceRef, branchName: string) => {
      const repoPath = pathOf(ref);
      if (repoPath === "/repo-a") {
        return repoASwitch.promise;
      }

      if (repoPath === "/repo-b") {
        return repoBSwitch.promise;
      }

      throw new Error(`Unexpected repository ${repoPath} for ${branchName}`);
    });
    workspaceHost.gitSwitchBranch = gitSwitchBranch;
    workspaceHost.gitGetBranches = mock(async () => []);
    const harness = createBranchHarness({ activeRepo: "/repo-a" });

    try {
      await harness.mount();

      let repoASwitchPromise: Promise<void> | undefined;
      await harness.run((value) => {
        repoASwitchPromise = value.switchBranch("feature/repo-a");
      });
      await harness.updateArgs({ activeRepo: "/repo-b" });

      let repoBSwitchPromise: Promise<void> | undefined;
      await harness.run((value) => {
        repoBSwitchPromise = value.switchBranch("feature/repo-b");
      });
      await harness.updateArgs({ activeRepo: "/repo-a" });

      expect(harness.getLatest().isSwitchingBranch).toBe(true);
      await harness.run(async (value) => {
        await value.switchBranch("feature/repo-a-duplicate");
      });
      expect(gitSwitchBranch).toHaveBeenCalledTimes(2);

      await harness.run(async () => {
        repoASwitch.resolve({ name: "feature/repo-a", detached: false });
        repoBSwitch.resolve({ name: "feature/repo-b", detached: false });
        await Promise.all([repoASwitchPromise, repoBSwitchPromise]);
        await flush();
      });

      expect(harness.getLatest().isSwitchingBranch).toBe(false);
    } finally {
      repoASwitch.resolve({ name: "feature/repo-a", detached: false });
      repoBSwitch.resolve({ name: "feature/repo-b", detached: false });
      await harness.unmount();
    }
  });

  test("ignores stale refresh results after the active repository changes", async () => {
    const currentBranchDeferred = Promise.withResolvers<GitCurrentBranch>();
    workspaceHost.gitGetCurrentBranch = mock(async (ref: RunnerWorkspaceRef) => {
      const repoPath = pathOf(ref);
      if (repoPath === "/repo-a") {
        return currentBranchDeferred.promise;
      }
      return {
        name: "develop",
        detached: false,
      };
    });
    workspaceHost.gitGetBranches = mock(async () => [
      {
        name: "main",
        isCurrent: true,
        isRemote: false,
      },
    ]);

    const harness = createBranchHarness({
      activeRepo: "/repo-a",
    });

    try {
      await harness.mount();

      let refresh: Promise<void> | undefined;
      await harness.run((value) => {
        refresh = value.refreshBranches();
      });

      await harness.updateArgs({
        activeRepo: "/repo-b",
      });
      await harness.run(flush);

      await harness.run(async () => {
        currentBranchDeferred.resolve({
          name: "main",
          detached: false,
        });
        await refresh;
        await flush();
      });

      expect(harness.getLatest().activeBranch).toBeNull();
      expect(harness.getLatest().branches).toHaveLength(0);
    } finally {
      currentBranchDeferred.resolve({ name: undefined, detached: false });
      await harness.unmount();
    }
  });

  test("propagates refresh failures after the active repository changes", async () => {
    const currentBranchDeferred = Promise.withResolvers<GitCurrentBranch>();
    const refreshError = new Error("branch read failed");
    workspaceHost.gitGetCurrentBranch = mock(async () => currentBranchDeferred.promise);
    workspaceHost.gitGetBranches = mock(async () => []);
    const harness = createBranchHarness({ activeRepo: "/repo-a" });

    try {
      await harness.mount();
      let refresh: Promise<void> | undefined;
      await harness.run((value) => {
        refresh = value.refreshBranches();
      });
      await harness.updateArgs({ activeRepo: "/repo-b" });

      const caughtErrors = new Array<Error>();
      await harness.run(async () => {
        currentBranchDeferred.reject(refreshError);
        try {
          await refresh;
        } catch (cause) {
          if (!(cause instanceof Error)) {
            throw new Error("Expected branch refresh to reject with Error.", { cause });
          }
          caughtErrors.push(cause);
        }
        await flush();
      });

      expect(caughtErrors).toEqual([refreshError]);
    } finally {
      currentBranchDeferred.resolve({ name: "main", detached: false });
      await harness.unmount();
    }
  });

  test("skips no-op branch switches when already attached", async () => {
    const gitSwitchBranch = mock(async (_ref: RunnerWorkspaceRef, branchName: string) => ({
      name: branchName,
      detached: false,
    }));
    workspaceHost.gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
    }));
    workspaceHost.gitGetBranches = mock(async () => [
      {
        name: "main",
        isCurrent: true,
        isRemote: false,
      },
    ]);
    workspaceHost.gitSwitchBranch = gitSwitchBranch;

    const harness = createBranchHarness({
      activeRepo: "/repo-a",
    });

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.refreshBranches();
      });
      await harness.run(async (value) => {
        await value.switchBranch("main");
      });

      expect(gitSwitchBranch).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the current branch and reports the error when switching fails", async () => {
    const switchError = new Error("branch checkout failed");
    const toastError = spyOn(toast, "error").mockImplementation(() => "toast-id");
    const onSwitched = mock(() => {});

    workspaceHost.gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
      revision: "abc123",
    }));
    workspaceHost.gitGetBranches = mock(async () => [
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
    workspaceHost.gitSwitchBranch = mock(async () => {
      throw switchError;
    });

    const harness = createBranchHarness({
      activeRepo: "/repo-a",
    });

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.refreshBranches();
      });

      await harness.run(async (value) => {
        await value.switchBranch("feature", onSwitched);
      });

      expect(harness.getLatest().activeBranch).toEqual({
        name: "main",
        detached: false,
        revision: "abc123",
      });
      expect(harness.getLatest().isSwitchingBranch).toBe(false);
      expect(onSwitched).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledWith("Failed to switch branch", {
        description: "branch checkout failed",
      });
    } finally {
      toastError.mockRestore();
      await harness.unmount();
    }
  });

  test("keeps the switched branch and rejects when branch list refresh fails after checkout", async () => {
    const branchListError = new Error("branch list unavailable");
    const toastError = spyOn(toast, "error").mockImplementation(() => "toast-id");
    const onSwitched = mock(() => {});

    workspaceHost.gitGetCurrentBranch = mock(async () => ({
      name: "main",
      detached: false,
      revision: "abc123",
    }));

    const initialBranches = [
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
    ];
    const gitGetBranches = mock(async () => initialBranches);
    gitGetBranches.mockImplementationOnce(async () => initialBranches);
    gitGetBranches.mockImplementationOnce(async () => {
      throw branchListError;
    });
    workspaceHost.gitGetBranches = gitGetBranches;
    workspaceHost.gitSwitchBranch = mock(async () => ({
      name: "feature",
      detached: false,
      revision: "def456",
    }));

    const harness = createBranchHarness({
      activeRepo: "/repo-a",
    });

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.refreshBranches();
      });

      const caughtErrors = new Array<Error>();
      await harness.run(async (value) => {
        try {
          await value.switchBranch("feature", onSwitched);
        } catch (cause) {
          if (!(cause instanceof Error)) {
            throw new Error("Expected branch list refresh to reject with Error.", { cause });
          }
          caughtErrors.push(cause);
        }
      });

      expect(harness.getLatest().activeBranch).toEqual({
        name: "feature",
        detached: false,
        revision: "def456",
      });
      expect(onSwitched).toHaveBeenCalledTimes(1);
      expect(harness.getLatest().branches).toEqual(initialBranches);
      expect(caughtErrors).toEqual([branchListError]);
      expect(toastError).toHaveBeenCalledWith(
        "Branch switched, but failed to refresh branch list",
        {
          description: "branch list unavailable",
        },
      );
    } finally {
      toastError.mockRestore();
      await harness.unmount();
    }
  });
});
