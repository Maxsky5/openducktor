import "../../test-support/dom-environment";
import { expect, test } from "bun:test";
import { useSyncExternalStore } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { runnerQueryKeys } from "../../queries/runner-keys";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { testTwoRunnerWorkspace, TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { useWorkspaceDraftRunner } from "./use-workspace-draft-runner";

/** A saved draft of `workspace-1` on the remote runner, in a view that shows that workspace. */
const createDraftView = () => {
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  const connection = createTestClientConnection();
  const { queryClient, drafts } = connection;
  queryClient.setQueryData(runnerQueryKeys.list, list);
  const store = drafts.newWorkspaceSessions;
  const { id } = store.createDraft("workspace-1");
  store.updateOptions(id, { runnerId: remote.runnerId });
  const workspace = { workspaceId: "workspace-1", checkouts };
  const harness = createHookHarness(
    () => {
      const draft = useSyncExternalStore(store.subscribe, () => store.getDraft(id)!);
      return useWorkspaceDraftRunner(workspace, draft);
    },
    undefined,
    {
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  return { list, remote, connection, queryClient, store, id, harness };
};

test("a draft for a removed runner moves to a registered runner", async () => {
  const { list, remote, connection, queryClient, store, id, harness } = createDraftView();
  try {
    await harness.mount();
    expect(harness.getLatest().choice.runnerId).toBe(remote.runnerId);
    await harness.run(() => {
      queryClient.setQueryData(runnerQueryKeys.list, {
        ...list,
        revision: list.revision + 1,
        runners: list.runners.slice(0, 1),
      });
    });
    await harness.waitFor(() => store.getDraft(id)?.options.runnerId === TEST_RUNNER_ID);
    expect(harness.getLatest().choice).toMatchObject({ runnerId: TEST_RUNNER_ID, ready: true });
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});

test("a draft that moves to another workspace does not keep the runner of the old one", async () => {
  const { connection, store, id, harness } = createDraftView();
  try {
    await harness.mount();
    // The mobile view still has the old workspace when the store publishes the moved draft.
    await harness.run(() => {
      store.updateOptions(id, { location: "local_worktree" });
      store.switchWorkspace(id, "workspace-2");
    });
    const moved = store.getDraft(id)!;
    expect(moved).toMatchObject({ workspaceId: "workspace-2", lifecycle: "retained" });
    expect(moved.options.runnerId).toBeUndefined();
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});
