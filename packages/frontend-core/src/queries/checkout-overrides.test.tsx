import "../test-support/dom-environment";
import { expect, mock, onTestFinished, test } from "bun:test";
import type { MachineEdits, RepoAction, RepoSharedSettingsReview } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import { effectiveRepoConfigFixture, repoConfigFixture } from "../test-support/repo-config-fixture";
import {
  TEST_RUNNER_ID,
  testTwoRunnerWorkspace,
  testWorkspaceRecordCheckouts,
} from "../test-support/runner-fixture";
import { settingsReview } from "../test-support/settings-review-fixture";
import { createSettingsSnapshotFixture } from "../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { useSaveWorkspaceSetting, useWorkspaceActionEdits } from "./checkout-overrides";

const action = (id: string): RepoAction => ({
  id,
  icon: "play",
  name: id,
  command: `run ${id}`,
  runOnWorktreeCreate: false,
  waitBeforeAgentStart: false,
});
const shared = action("shared");
const setup = action("setup");
const server = action("server");
const lint = action("lint");

/** A runner that kept "setup" and "lint" at the upgrade, with the workspace action between them. */
const upgradedReview = (changes: Partial<RepoSharedSettingsReview> = {}) => {
  const review = settingsReview(
    { version: 1, actions: [shared] },
    {
      local: {
        actions: [
          { position: 0, action: setup },
          { position: 2, action: lint },
        ],
        defaultActionId: "setup",
      },
      ...changes,
    },
  );
  review.effective.actions = { items: [shared, setup, server, lint], defaultActionId: "setup" };
  return review;
};

const renderEdits = async ({
  review = upgradedReview(),
  checkouts = testTwoRunnerWorkspace().checkouts,
} = {}) => {
  const save = mock<HostClient["workspaceSaveSettingsSnapshot"]>(async () => ({
    type: "saved",
    shared: "saved",
    preferences: "unchanged",
    workspaces: [],
    runtimeApplications: [],
  }));
  const actions = { items: [server], defaultActionId: null };
  const connection = createTestClientConnection({
    client: {
      workspaceGetRepoConfig: async () =>
        effectiveRepoConfigFixture({ actions: { items: [server], defaultActionId: "server" } }),
      workspaceGetSettingsSnapshot: async () =>
        createSettingsSnapshotFixture({ workspaces: { repo: repoConfigFixture({ actions }) } }),
      workspaceSaveSettingsSnapshot: save,
    },
  });
  let lastSave: Promise<unknown> = Promise.resolve();
  const view = renderHook(
    () => {
      const setting = useSaveWorkspaceSetting();
      return useWorkspaceActionEdits(review, { checkouts }, (request) => {
        lastSave = setting.mutateAsync(request);
      });
    },
    {
      wrapper: ({ children }: PropsWithChildren) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  onTestFinished(async () => {
    view.unmount();
    await connection.dispose();
  });
  await waitFor(() => expect(view.result.current.setDefault).not.toBeNull());
  return {
    save,
    saved: () => save.mock.calls.map(([snapshot]) => snapshot.workspaces?.repo),
    edits: () => view.result.current,
    /** Runs one edit to the end of its save, and returns the error of the save. */
    run: (edit: () => void) =>
      act(async () => {
        edit();
        return lastSave.then(
          () => null,
          (cause: Error) => cause.message,
        );
      }),
  };
};

const runnerSave = (overrides: MachineEdits) => ({
  checkout: { runnerId: TEST_RUNNER_ID, expectedRepoPath: "/repo", overrides },
});

test("moves an action with its ID and place, and keeps the default that names it", async () => {
  const { edits, run, saved } = await renderEdits();
  expect(await run(() => edits().giveToAllRunners(setup))).toBeNull();
  expect(saved()).toEqual([
    { actions: { items: [setup, server], defaultActionId: "setup" } },
    runnerSave({ local: { actions: ["lint"] } }),
  ]);
});

test("a shared action does not take the place of the default that the runner shows", async () => {
  const { edits, run, saved } = await renderEdits();
  expect(await run(() => edits().giveToAllRunners(lint))).toBeNull();
  expect(saved()[0]).toEqual({ actions: { items: [server, lint], defaultActionId: "setup" } });
});

test("the default of a single runner moves too, for a runner that the user links later", async () => {
  const { edits, run, saved } = await renderEdits({ checkouts: testWorkspaceRecordCheckouts() });
  expect(edits().canGiveToAllRunners(lint)).toBe(false);
  expect(await run(() => edits().setDefault?.(lint))).toBeNull();
  expect(saved()).toEqual([
    { actions: { items: [server, lint], defaultActionId: "lint" } },
    runnerSave({ local: { actions: ["setup"] } }),
  ]);
});

test("an action of the workspace or of the shared file never moves", async () => {
  // The user customized the action of the file, and the file waits for trust again.
  const review = upgradedReview({
    trust: "commands_changed",
    overrides: { actions: [shared] },
  });
  const { edits, run, saved } = await renderEdits({ review });
  for (const { id } of [shared, server]) {
    expect(edits().canGiveToAllRunners(action(id))).toBe(false);
    expect(await run(() => edits().setDefault?.(action(id)))).toBeNull();
    expect(saved().at(-1)).toEqual({ defaultActionId: id });
  }
});

test("a failed move never loses the action and tells which copy stays", async () => {
  const { edits, run, save } = await renderEdits();
  save.mockRejectedValueOnce(new Error("The server is busy."));
  expect(await run(() => edits().giveToAllRunners(lint))).toBe("The server is busy.");
  // The workspace did not get the action, so the runner keeps it.
  expect(save).toHaveBeenCalledTimes(1);

  save.mockImplementation(async ({ workspaces }) => {
    if (workspaces?.repo?.checkout) throw new Error("The runner is offline.");
    return {
      type: "saved",
      shared: "saved",
      preferences: "unchanged",
      workspaces: [],
      runtimeApplications: [],
    };
  });
  expect(await run(() => edits().giveToAllRunners(lint))).toBe(
    'The workspace has "lint" now, but this runner also keeps its own copy. Delete or reset the copy. The runner is offline.',
  );
});
