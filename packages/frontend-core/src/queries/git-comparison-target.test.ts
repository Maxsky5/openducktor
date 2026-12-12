import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { createTestClientConnection } from "../test-support/test-client-connection";
import type { GitReadContext } from "@openducktor/contracts";
import {
  gitComparisonTargetQueryOptions,
  gitQueryKeys,
  invalidateGitWorkingDirectoryQueries,
  currentBranchQueryOptions,
  localChangesQueryOptions,
  worktreeBranchQueryOptions,
  worktreeStatusQueryOptions,
} from "./git";
import { scheduleWorkspaceRefresh, workspaceReadContext } from "./workspace-refresh";
import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { TEST_RUNNER_ID, testWorkspaceCheckout } from "../test-support/runner-fixture";

const CHECKOUT = testWorkspaceCheckout("/repo");

test("comparison target reads keep the working directory and target in their query keys", async () => {
  const calls: Array<{ checkout: RunnerWorkspaceRef; workingDir: string; branch: string }> = [];
  const { queryClient: client } = createTestClientConnection({
    client: {
      gitGetComparisonTarget: async (
        checkout: RunnerWorkspaceRef,
        workingDir: string,
        target: { branch: string },
      ) => {
        calls.push({ checkout, workingDir, branch: target.branch });
        return { kind: "available" as const, reference: target.branch };
      },
    },
  });
  await client.fetchQuery(
    gitComparisonTargetQueryOptions(CHECKOUT, "/repo", { branch: "@{upstream}" }, "main"),
  );
  await client.fetchQuery(
    gitComparisonTargetQueryOptions(CHECKOUT, "/worktree", { branch: "main" }, ""),
  );
  expect(calls).toEqual([
    { checkout: CHECKOUT, workingDir: "/repo", branch: "@{upstream}" },
    { checkout: CHECKOUT, workingDir: "/worktree", branch: "main" },
  ]);
  const cached: unknown = client.getQueryData(
    gitComparisonTargetQueryOptions(CHECKOUT, "/repo", { branch: "@{upstream}" }, "main").queryKey,
  );
  expect(cached).toEqual({ kind: "available", reference: "@{upstream}" });
  await client.fetchQuery(
    gitComparisonTargetQueryOptions(CHECKOUT, "/repo", { branch: "@{upstream}" }, "feature"),
  );
  expect(calls).toHaveLength(3);
});

test("Git invalidation keeps other worktrees fresh", async () => {
  const client = new QueryClient();
  const rootTarget = gitQueryKeys.comparisonTarget(
    CHECKOUT,
    "/repo",
    { branch: "@{upstream}" },
    "main",
  );
  const worktreeTarget = gitQueryKeys.comparisonTarget(
    CHECKOUT,
    "/worktree",
    { branch: "main" },
    "",
  );
  const rootStatus = gitQueryKeys.worktreeStatus(CHECKOUT, "@{upstream}", "/repo");
  const worktreeStatus = gitQueryKeys.worktreeStatus(CHECKOUT, "main", "/worktree");
  for (const key of [rootTarget, worktreeTarget, rootStatus, worktreeStatus]) {
    client.setQueryData(key, {});
  }

  await invalidateGitWorkingDirectoryQueries(client, CHECKOUT, "/repo");

  expect(client.getQueryState(rootTarget)?.isInvalidated).toBe(true);
  expect(client.getQueryState(rootStatus)?.isInvalidated).toBe(true);
  expect(client.getQueryState(worktreeTarget)?.isInvalidated).toBe(false);
  expect(client.getQueryState(worktreeStatus)?.isInvalidated).toBe(false);
});

test.each(["/repo", "/worktree"])(
  "a branch change in %s invalidates completed and pending comparisons",
  async (directory) => {
    let name = "feature";
    const { queryClient: client } = createTestClientConnection({
      client: { gitGetCurrentBranch: async () => ({ name, detached: false }) },
    });
    const readBranch = () =>
      directory === "/repo"
        ? client.fetchQuery({ ...currentBranchQueryOptions(CHECKOUT), staleTime: 0 })
        : client.fetchQuery({
            ...worktreeBranchQueryOptions(CHECKOUT, directory),
            staleTime: 0,
          });
    const statusKey = gitQueryKeys.worktreeStatus(CHECKOUT, "HEAD", directory, "feature");
    const otherKey = gitQueryKeys.worktreeStatus(CHECKOUT, "HEAD", "/other", "feature");
    const pending = Promise.withResolvers<string>();
    try {
      await readBranch();
      client.setQueryData(statusKey, "before");
      client.setQueryData(otherKey, "other");
      await readBranch();
      expect(client.getQueryState(statusKey)?.isInvalidated).toBe(false);
      const read = client
        .fetchQuery({ queryKey: statusKey, queryFn: () => pending.promise, staleTime: 0 })
        .catch(() => undefined);
      name = "other";
      await readBranch();
      expect(client.getQueryState(statusKey)?.isInvalidated).toBe(true);
      pending.resolve("late");
      await read;
      expect(client.getQueryData<string>(statusKey)).toBe("before");
      expect(client.getQueryState(statusKey)?.isInvalidated).toBe(true);
      expect(client.getQueryState(otherKey)?.isInvalidated).toBe(false);
    } finally {
      pending.resolve("late");
      client.clear();
    }
  },
);

test("Git actions invalidate root status cached without an explicit working directory", async () => {
  let revision = 1;
  const status = () => ({
    currentBranch: { name: "feature", detached: false },
    fileStatuses: [],
    fileDiffs: [],
    targetAheadBehind: { ahead: revision, behind: 0 },
    upstreamAheadBehind: { outcome: "untracked" as const, ahead: revision },
    snapshot: {
      effectiveWorkingDir: "/repo",
      targetBranch: "HEAD",
      diffScope: "uncommitted" as const,
      observedAtMs: revision,
      hashVersion: 1,
      statusHash: "0123456789abcdef",
      diffHash: "fedcba9876543210",
    },
  });
  const { queryClient: client } = createTestClientConnection({
    client: { gitGetWorktreeStatus: async () => status() },
  });
  const read = () =>
    client.fetchQuery({
      ...worktreeStatusQueryOptions(CHECKOUT, "HEAD", null, "feature"),
      staleTime: Infinity,
    });
  try {
    await read();
    revision = 2;
    await invalidateGitWorkingDirectoryQueries(client, CHECKOUT, "/repo");
    const status = await read();
    expect(status.targetAheadBehind.ahead).toBe(2);
  } finally {
    client.clear();
  }
});

test("the reads of one directory refresh send one refresh ID so the host checks the directory once", async () => {
  const contexts: Record<string, GitReadContext | undefined> = {};
  const { queryClient: client } = createTestClientConnection({
    client: {
      gitGetCurrentBranch: async (_workspace, _workingDir, readContext) => {
        contexts.branch = readContext;
        return { name: "feature", detached: false, revision: "head" };
      },
      gitGetComparisonTarget: async (_workspace, _workingDir, target, readContext) => {
        contexts.comparison = readContext;
        return { kind: "available" as const, reference: target.branch };
      },
      gitGetWorktreeStatus: async (_workspace, _target, _scope, _workingDir, readContext) => {
        contexts.status = readContext;
        throw new Error("The status is not needed for this check.");
      },
      gitGetLocalChanges: async (_workspace, _workingDir, readContext) => {
        contexts.local = readContext;
        throw new Error("The local changes are not needed for this check.");
      },
    },
  });
  let refreshId: string | undefined;
  await scheduleWorkspaceRefresh(
    client,
    TEST_RUNNER_ID,
    "/worktree",
    "incremental",
    async () => {},
    {
      consumer: {},
      context: "worktree",
      priority: 0,
      mayFetch: false,
      run: async () => {
        refreshId = workspaceReadContext(client, TEST_RUNNER_ID, "/worktree")?.refreshId;
        await client.fetchQuery(worktreeBranchQueryOptions(CHECKOUT, "/worktree"));
        await client.fetchQuery(
          gitComparisonTargetQueryOptions(CHECKOUT, "/worktree", { branch: "main" }, "feature"),
        );
        await Promise.allSettled([
          client.fetchQuery(worktreeStatusQueryOptions(CHECKOUT, "main", "/worktree", "feature")),
          client.fetchQuery(localChangesQueryOptions(CHECKOUT, "/worktree", "feature")),
        ]);
      },
    },
  );
  if (!refreshId) throw new Error("The refresh did not set a read context.");
  const context = { refreshId };
  expect(contexts).toEqual({
    branch: context,
    comparison: context,
    status: context,
    local: context,
  });

  await client.fetchQuery({ ...worktreeBranchQueryOptions(CHECKOUT, "/worktree"), staleTime: 0 });
  expect(contexts.branch).toBeUndefined();
});
