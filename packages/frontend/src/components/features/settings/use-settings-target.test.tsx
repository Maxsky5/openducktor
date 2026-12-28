import { expect, test } from "bun:test";
import type { RuntimeProfileSettings, SettingsSnapshot } from "@openducktor/contracts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { workspaceQueryKeys } from "@openducktor/frontend-core/queries/workspace";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { testRunnersList } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { waitFor } from "@testing-library/react";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { useSettingsModalDirtyState } from "./use-settings-modal-dirty-state";
import { useSettingsTarget } from "./use-settings-target";

const profile = (id: string): RuntimeProfileSettings => ({
  id,
  runtimeKind: "codex",
  name: id,
  enabled: true,
  executablePath: "/bin/codex",
  loginFolder: null,
  arguments: [],
  environment: [],
});

test("an outage of the runner keeps the edits of its profiles", async () => {
  const shared = createSettingsSnapshotFixture();
  const onRunner: SettingsSnapshot = {
    ...shared,
    runtimeProfiles: [profile("codex"), profile("old")],
  };
  const list = testRunnersList();
  const studio = {
    ...list.runners[0]!,
    kind: "remote" as const,
    runnerId: crypto.randomUUID(),
    displayName: "Studio",
  };
  const both = { ...list, runners: [...list.runners, studio] };
  let online = true;
  const connection = createTestClientConnection({
    client: {
      workspaceGetSettingsSnapshot: async (runnerId) => {
        if (runnerId === undefined) return { ...shared, runtimeProfiles: [] };
        if (!online) throw new Error("Studio is offline.");
        return structuredClone(onRunner);
      },
    },
  });
  const { queryClient } = connection;
  queryClient.setQueryData(runnerQueryKeys.list, both);
  connection.runnerSelection.select(null, studio.runnerId);
  const policy = { kind: "preferred" as const, workspaceId: null };
  const harness = createHookHarness(
    () => {
      const target = useSettingsTarget({ open: true, workspaces: [], policy, readFiles: false });
      const { machineDirty } = useSettingsModalDirtyState({
        open: true,
        target,
        sharedFilesDirty: false,
      });
      return { ...target, machineDirty };
    },
    undefined,
    {
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  const profileIds = () =>
    harness.getLatest().snapshotState.snapshotDraft?.runtimeProfiles?.map(({ id }) => id);
  /** The runner list changes, and each settings read runs again, as the runner event does. */
  const setOnline = (next: boolean) =>
    harness.run(async () => {
      online = next;
      queryClient.setQueryData(runnerQueryKeys.list, {
        ...both,
        revision: both.revision + (next ? 2 : 1),
        runners: both.runners.map((row) =>
          row.runnerId === studio.runnerId && !next
            ? { ...row, status: "offline" as const, instanceId: null }
            : row,
        ),
      });
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.settingsSnapshot() });
    });
  try {
    await harness.mount();
    await waitFor(() => expect(profileIds()).toEqual(["codex", "old"]));
    await harness.run(({ snapshotState }) =>
      snapshotState.setSnapshotDraft(
        (draft) => draft && { ...draft, runtimeProfiles: [profile("codex")] },
      ),
    );
    await setOnline(false);
    await waitFor(() => expect(harness.getLatest().machine.ready).toBe(false));
    expect(profileIds()).toEqual(["codex"]);
    await setOnline(true);
    await waitFor(() => expect(harness.getLatest().machine.ready).toBe(true));
    expect(profileIds()).toEqual(["codex"]);
    expect(harness.getLatest().machineDirty).toBe(true);
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});
