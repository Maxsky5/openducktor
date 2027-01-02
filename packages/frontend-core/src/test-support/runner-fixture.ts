import type { QueryClient } from "@tanstack/react-query";
import { runnerQueryKeys } from "../queries/runner-keys";
import { runnersForDisplay } from "@openducktor/core";
import type { RunnerChoice } from "../queries/runners";
import {
  checkoutBinding,
  RUNNER_RESOURCES_CAPABILITY,
  RUNNER_MODEL_CHOICES_CAPABILITY,
  RUNNER_SUBAGENTS_CAPABILITY,
  RUNNER_MODEL_SELECTION_CAPABILITY,
  RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY,
  RUNNER_SESSION_FOLDERS_CAPABILITY,
  type RunnerWorkspaceRef,
  type RunnersListResult,
} from "@openducktor/contracts";
import type { WorkspaceCheckoutRef } from "../workspaces/workspace-runner";

/** The runner of every test fixture. It is a valid runner ID. */
export const TEST_RUNNER_ID = "00000000-0000-4000-8000-000000000001";

/** The checkout of a workspace on the test runner. */
export const testRunnerWorkspace = (workspaceId = "workspace-1"): RunnerWorkspaceRef => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId,
});

/** The checkout of a workspace on the test runner, with its repository folder. */
export const testWorkspaceCheckout = (
  repoPath = "/repo",
  workspaceId = "workspace-1",
): WorkspaceCheckoutRef => ({ runnerId: TEST_RUNNER_ID, workspaceId, repoPath });

/** The `checkout` field of a workspace record on the test runner. */
export const testWorkspaceRecordCheckout = (repoPath = "/repo") => ({
  runnerId: TEST_RUNNER_ID,
  repoPath,
  hasConfig: true,
  configuredWorktreeBasePath: null,
  defaultWorktreeBasePath: null,
  effectiveWorktreeBasePath: null,
});

/** The identity of an OpenCode session in its own worktree on the test runner. */
export const sessionIdentityFixture = (externalSessionId: string) => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind: "opencode" as const,
  workingDirectory: `/repo/worktrees/${externalSessionId}`,
});
export const testRunnersList = (): RunnersListResult => ({
  serverId: "00000000-0000-4000-8000-000000000003",
  hostInstanceId: "host",
  revision: 0,
  runners: [
    {
      runnerId: TEST_RUNNER_ID,
      kind: "embedded",
      displayName: "This computer",
      platform: "linux",
      appVersion: "1.0",
      status: "online",
      instanceId: "test-runner",
      capabilities: [
        RUNNER_MODEL_CHOICES_CAPABILITY,
        RUNNER_SUBAGENTS_CAPABILITY,
        RUNNER_MODEL_SELECTION_CAPABILITY,
        RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY,
        RUNNER_SESSION_FOLDERS_CAPABILITY,
      ],
    },
  ],
});
/** The runner list whose runners serve the resources of their machine. */
export const withRunnerResources = (list = testRunnersList()): RunnersListResult => ({
  ...list,
  runners: list.runners.map((row) => ({
    ...row,
    capabilities: [...row.capabilities, RUNNER_RESOURCES_CAPABILITY],
  })),
});
export const testWorkspaceRecordCheckouts = (repoPath = "/repo") => [
  checkoutBinding(testWorkspaceRecordCheckout(repoPath)),
];
export const testLaunchWorkspace = (repoPath = "/repo", workspaceId = "workspace-1") => ({
  workspaceId,
  checkouts: testWorkspaceRecordCheckouts(repoPath),
});

export function testTwoRunnerWorkspace() {
  const list = testRunnersList();
  const remote = {
    ...list.runners[0]!,
    runnerId: crypto.randomUUID(),
    kind: "remote" as const,
    displayName: "Studio",
  };
  list.runners.push(remote);
  const checkouts = [
    ...testWorkspaceRecordCheckouts(),
    checkoutBinding({ ...testWorkspaceRecordCheckout("/studio/repo"), runnerId: remote.runnerId }),
  ];
  return { list, remote, checkouts };
}

/** Mount a ready workspace without a runner discovery phase. */
export function seedTestRunner(client: QueryClient) {
  client.setQueryData(runnerQueryKeys.list, testRunnersList());
}

export function testRunnerChoice(): RunnerChoice {
  const list = runnersForDisplay(testRunnersList());
  return {
    runnerId: TEST_RUNNER_ID,
    runner: list.runners[0],
    list,
    select: () => {},
    reason: null,
    ready: true,
    isStarting: false,
    showRunner: false,
    isPending: false,
    locked: false,
    options: list.runners,
  };
}
