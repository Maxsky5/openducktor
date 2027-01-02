import { expect, test } from "bun:test";
import { RUNNER_SESSION_FOLDERS_CAPABILITY, type RunnerSummary } from "@openducktor/contracts";
import { runnerBlockReason, createRunnerSelection } from "../connection/runner-selection";
import { createMemoryClientStorage } from "../platform/client-storage";
import { createFeedbackFake } from "../test-support/feedback-fake";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testWorkspaceRecordCheckouts,
} from "../test-support/runner-fixture";
import { UNUSED_NO_PROJECT_WORKSPACE } from "./workspace-functions";
import {
  catalogCheckout,
  linkableRunners,
  missingCheckoutMessage,
  onlineWorkspaceRunners,
  readableCheckout,
  readableWorkspace,
  repositoriesForRunner,
  workspaceAccessRef,
  workspaceRunnerIds,
} from "./workspace-runner";

const noProject = UNUSED_NO_PROJECT_WORKSPACE;
/** A repository workspace that no runner has. It also has an empty checkout list. */
const unlinked = { ...noProject, workspaceId: "repo", workspaceName: "Repo" };
const remoteId = "a41b389f-0000-4000-8000-000000000002";

const runnersWith = (remote: Partial<RunnerSummary>) => {
  const list = testRunnersList();
  list.runners.push({
    ...list.runners[0]!,
    runnerId: remoteId,
    kind: "remote",
    displayName: "Studio",
    ...remote,
  });
  return list;
};

test("No project needs no checkout, and a repository workspace without one keeps its setup warning", () => {
  const list = testRunnersList();
  expect(runnerBlockReason(list, TEST_RUNNER_ID, noProject)).toBeNull();
  expect(runnerBlockReason(list, null, unlinked)).toBe(
    "Open Runners, choose a computer and set up this repository.",
  );
  expect(missingCheckoutMessage(noProject)).toBeNull();
  expect(missingCheckoutMessage(unlinked)).toContain("needs a repository folder");
  expect(onlineWorkspaceRunners(noProject, list.runners)).toHaveLength(1);
  expect(onlineWorkspaceRunners(unlinked, list.runners)).toEqual([]);
});

test("an older runner cannot work for No project, and the reason asks for an update", () => {
  const list = runnersWith({});
  list.runners[1]!.capabilities = list.runners[1]!.capabilities.filter(
    (capability) => capability !== RUNNER_SESSION_FOLDERS_CAPABILITY,
  );
  expect(runnerBlockReason(list, remoteId, noProject)).toBe(
    "Update OpenDucktor on Studio to use No project there.",
  );
  expect(onlineWorkspaceRunners(noProject, list.runners).map((row) => row.runnerId)).toEqual([
    TEST_RUNNER_ID,
  ]);
  // Its earlier sessions still show, with the reason.
  expect(workspaceRunnerIds(noProject, list.runners)).toEqual([TEST_RUNNER_ID, remoteId]);
});

test.each([
  ["offline", "Runner offline. Reconnect Studio to continue."],
  ["revoked", "Access revoked for Studio."],
] as const)(
  "No project cannot use a runner that is %s, and the reason says why",
  (status, reason) => {
    const list = runnersWith({ status });
    expect(runnerBlockReason(list, remoteId, noProject)).toStartWith(reason);
  },
);

test("No project starts on the last used runner, and else on the host computer", () => {
  const list = runnersWith({});
  const selection = createRunnerSelection(createMemoryClientStorage(), createFeedbackFake());
  expect(selection.chosen(list, noProject)).toBe(TEST_RUNNER_ID);
  selection.launched(list.serverId, {
    runnerId: remoteId,
    workspaceId: noProject.workspaceId,
  });
  selection.select(noProject.workspaceId, null);
  expect(selection.chosen(list, noProject)).toBe(remoteId);
});

test("No project gives a readable workspace without a checkout, unlike an offline runner", () => {
  const ref = workspaceAccessRef(noProject, TEST_RUNNER_ID);
  expect(readableWorkspace(ref)).toBe(ref);
  expect(readableCheckout(ref)).toBeNull();
  const offline = { runnerId: TEST_RUNNER_ID, workspaceId: noProject.workspaceId, repoPath: null };
  expect(readableWorkspace(offline)).toBeNull();
  expect(workspaceAccessRef(unlinked, TEST_RUNNER_ID)).toBeNull();
});

test("a runner reads its models in the folder of a repository while No project is selected", () => {
  const repo = { ...unlinked, checkouts: testWorkspaceRecordCheckouts("/repo") };
  expect(catalogCheckout(TEST_RUNNER_ID, [noProject, repo], noProject)?.repoPath).toBe("/repo");
  expect(catalogCheckout(TEST_RUNNER_ID, [noProject, unlinked], noProject)).toBeNull();
});

test("a runner cannot link No project", () => {
  const { runners } = testRunnersList();
  expect(linkableRunners(noProject, runners)).toEqual([]);
  expect(linkableRunners(unlinked, runners)).toHaveLength(1);
  const [entry, ...others] = repositoriesForRunner([noProject, unlinked], TEST_RUNNER_ID);
  expect(entry?.workspace).toBe(unlinked);
  expect(others).toEqual([]);
});
