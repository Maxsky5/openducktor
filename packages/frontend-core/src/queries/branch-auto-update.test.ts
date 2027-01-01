import { expect, test } from "bun:test";
import type { BranchAutoUpdateSnapshot, BranchUpdateOutcome } from "@openducktor/contracts";
import type { QueryKey } from "@tanstack/react-query";
import type { HostConnection } from "../connection/host-connection";
import { connectionReconnectedEvent } from "../recovery/connection-control-events";
import {
  TEST_RUNNER_ID,
  testLaunchWorkspace,
  testRunnerWorkspace,
} from "../test-support/runner-fixture";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import { branchAutoUpdateQueryOptions, observeBranchAutoUpdates } from "./branch-auto-update";
import { gitQueryKeys } from "./git";

const WORKSPACE = testRunnerWorkspace();
const resultsKey = branchAutoUpdateQueryOptions(WORKSPACE.workspaceId).queryKey;
const repositoryKey = gitQueryKeys.worktreeBranch(WORKSPACE, "/repo");
const worktreeKey = gitQueryKeys.worktreeBranch(WORKSPACE, "/repo/worktrees/task-1");

const snapshot = (result: BranchUpdateOutcome, checkedAt: string): BranchAutoUpdateSnapshot => ({
  workspaceId: WORKSPACE.workspaceId,
  checkouts: [{ runnerId: TEST_RUNNER_ID, result: { ...result, checkedAt } }],
});
const UPDATED: BranchUpdateOutcome = { outcome: "updated", branch: "main", commitOid: "abc" };

const setup = async () => {
  let emit!: Parameters<HostConnection["subscribeBranchAutoUpdates"]>[0];
  const { queryClient } = createTestClientConnection({
    host: createTestHostConnection({
      subscribeBranchAutoUpdates: async (listener) => {
        emit = listener;
        return () => {};
      },
    }),
  });
  const stop = observeBranchAutoUpdates(queryClient, () => [testLaunchWorkspace()]);
  const isStale = (key: QueryKey) => queryClient.getQueryState(key)?.isInvalidated === true;
  const showViews = () => {
    for (const key of [repositoryKey, worktreeKey]) queryClient.setQueryData(key, { read: 1 });
  };
  showViews();
  const receive = async (event: Parameters<typeof emit>[0]) => {
    await emit(event);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { queryClient, receive, isStale, showViews, stop };
};

test("an event replaces the results, and a new update refreshes only its checkout", async () => {
  const { queryClient, receive, isStale, showViews, stop } = await setup();

  const first = snapshot(UPDATED, "2027-01-01T10:00:00.000Z");
  await receive(first);
  expect(queryClient.getQueryData(resultsKey)).toEqual(first);
  expect(isStale(repositoryKey)).toBe(true);
  expect(isStale(worktreeKey)).toBe(false);

  // Another machine gave a result, so the event repeats the old update of this one.
  showViews();
  await receive(first);
  await receive(snapshot({ outcome: "up_to_date", branch: "main" }, "2027-01-01T10:05:00.000Z"));
  expect(isStale(repositoryKey)).toBe(false);

  await receive(snapshot(UPDATED, "2027-01-01T10:10:00.000Z"));
  expect(isStale(repositoryKey)).toBe(true);
  stop();
});

test("a reconnect reads the results again only after missed events", async () => {
  const { receive, isStale, stop } = await setup();
  await receive(snapshot(UPDATED, "2027-01-01T10:00:00.000Z"));
  const coverage = { hostChanged: false, missedEventNames: [] };

  await receive(connectionReconnectedEvent(false, coverage));
  expect(isStale(resultsKey)).toBe(false);
  await receive(connectionReconnectedEvent(true, coverage));
  expect(isStale(resultsKey)).toBe(true);
  stop();
});
