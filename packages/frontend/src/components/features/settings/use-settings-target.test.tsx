import { expect, test } from "bun:test";
import type { RuntimeProfileSettings, SettingsSnapshot } from "@openducktor/contracts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { workspaceQueryKeys } from "@openducktor/frontend-core/queries/workspace";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  TEST_RUNNER_ID,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { waitFor } from "@testing-library/react";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { useSettingsModalDirtyState } from "./use-settings-modal-dirty-state";
import { useSettingsTarget } from "./use-settings-target";

const profile = (
  id: string,
  name: string,
  executablePath = "/bin/codex",
): RuntimeProfileSettings => ({
  id,
  runtimeKind: "codex",
  name,
  enabled: true,
  executablePath,
  loginFolder: null,
  arguments: [],
  environment: [],
});

type StudioStatus = "online" | "offline" | "forgotten";

/** Settings of a server with the embedded runner and Studio, which is the selected computer. */
const setup = () => {
  const shared = createSettingsSnapshotFixture();
  // Each runner has a default profile with the same ID.
  const onEmbedded = { ...shared, runtimeProfiles: [profile("codex", "Local")] };
  const onStudio = {
    ...shared,
    runtimeProfiles: [profile("codex", "Codex"), profile("old", "Old")],
  };
  const list = testRunnersList();
  const studio = {
    ...list.runners[0]!,
    kind: "remote" as const,
    runnerId: crypto.randomUUID(),
    displayName: "Studio",
  };
  let status: StudioStatus = "online";
  const connection = createTestClientConnection({
    client: {
      workspaceGetSettingsSnapshot: async (runnerId) => {
        if (runnerId === undefined && status !== "forgotten")
          return { ...shared, runtimeProfiles: [] };
        if (runnerId !== studio.runnerId) return structuredClone(onEmbedded);
        if (status !== "online") throw new Error("Studio is offline.");
        return structuredClone(onStudio);
      },
    },
  });
  const { queryClient } = connection;
  const policy = { kind: "preferred" as const, workspaceId: null };
  /** Opens Settings as a new dialog does. */
  const createSettings = () =>
    createHookHarness(
      () => {
        const target = useSettingsTarget({ open: true, workspaces: [], policy, readFiles: false });
        const { machineDirty } = useSettingsModalDirtyState({
          open: true,
          target,
          sharedFilesDirty: false,
        });
        const draft = target.snapshotState.snapshotDraft;
        return {
          ...target,
          machineDirty,
          draft,
          profiles: draft?.runtimeProfiles?.map(({ name }) => name),
          doneVisibleDays: draft?.kanban.doneVisibleDays,
        };
      },
      undefined,
      {
        wrapper: ({ children }) => (
          <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
        ),
      },
    );
  let settings = createSettings();
  let { revision } = list;
  const publish = (next: StudioStatus) => {
    status = next;
    revision += 1;
    const row =
      next === "offline" ? { ...studio, status: "offline" as const, instanceId: null } : studio;
    queryClient.setQueryData(runnerQueryKeys.list, {
      ...list,
      revision,
      runners: next === "forgotten" ? list.runners : [...list.runners, row],
    });
  };
  publish("online");
  connection.runnerSelection.select(null, studio.runnerId);
  return {
    studio,
    onEmbedded,
    savedDays: shared.kanban.doneVisibleDays,
    latest: () => settings.getLatest(),
    select: (runnerId: string) => settings.run((state) => state.select(runnerId)),
    open: async () => {
      await settings.mount();
      await waitFor(() => expect(settings.getLatest().draft).not.toBeNull());
    },
    /** Closes Settings, then changes Studio while no view reads its settings. */
    closeAndReopen: async (next: StudioStatus) => {
      await settings.unmount();
      queryClient.removeQueries({ queryKey: workspaceQueryKeys.settingsSnapshot() });
      publish(next);
      settings = createSettings();
      await settings.mount();
    },
    /** The runner list changes, and each settings read runs again, as the runner event does. */
    change: (next: StudioStatus) =>
      settings.run(async () => {
        publish(next);
        await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.settingsSnapshot() });
      }),
    edit: (change: (draft: SettingsSnapshot) => SettingsSnapshot) =>
      settings.run(({ snapshotState }) =>
        snapshotState.setSnapshotDraft((draft) => draft && change(draft)),
      ),
    dispose: async () => {
      await settings.unmount();
      await connection.dispose();
    },
  };
};

const editDays = (draft: SettingsSnapshot): SettingsSnapshot => ({
  ...draft,
  kanban: { ...draft.kanban, doneVisibleDays: draft.kanban.doneVisibleDays + 1 },
});
const editProfiles = (draft: SettingsSnapshot): SettingsSnapshot => ({
  ...draft,
  runtimeProfiles: [profile("codex", "Codex", "/opt/codex")],
});

test("an outage of the runner keeps the edits of its profiles", async () => {
  const s = setup();
  try {
    await s.open();
    expect(s.latest().profiles).toEqual(["Codex", "Old"]);
    await s.edit(editProfiles);
    await s.change("offline");
    await waitFor(() => expect(s.latest().machine.ready).toBe(false));
    expect(s.latest().profiles).toEqual(["Codex"]);
    await s.change("online");
    await waitFor(() => expect(s.latest().machine.ready).toBe(true));
    expect(s.latest().profiles).toEqual(["Codex"]);
    expect(s.latest().machineDirty).toBe(true);
  } finally {
    await s.dispose();
  }
});

test("a kept draft without runner edits opens while the runner is offline and follows another one", async () => {
  const s = setup();
  try {
    await s.open();
    await s.edit(editDays);
    await s.closeAndReopen("offline");
    await waitFor(() => expect(s.latest().doneVisibleDays).toBe(s.savedDays + 1));
    expect(s.latest().snapshotState.settingsError).toBeNull();
    expect(s.latest().owner).toBeNull();
    await s.select(TEST_RUNNER_ID);
    await waitFor(() => expect(s.latest().profiles).toEqual(["Local"]));
    expect(s.latest().runnerId).toBe(TEST_RUNNER_ID);
    expect(s.latest().doneVisibleDays).toBe(s.savedDays + 1);
  } finally {
    await s.dispose();
  }
});

test("a kept draft with runner edits opens on its offline runner and keeps them", async () => {
  const s = setup();
  try {
    await s.open();
    await s.edit((draft) => editProfiles(editDays(draft)));
    await s.closeAndReopen("offline");
    await waitFor(() =>
      expect(s.latest().snapshotState.settingsError).toContain("Studio is offline"),
    );
    expect(s.latest().machine.runner).toMatchObject({ displayName: "Studio", status: "offline" });
    expect(s.latest()).toMatchObject({
      profiles: ["Codex"],
      doneVisibleDays: s.savedDays + 1,
      machineDirty: true,
    });
    await s.change("online");
    await waitFor(() => expect(s.latest().snapshotState.settingsError).toBeNull());
    expect(s.latest().profiles).toEqual(["Codex"]);
    expect(s.latest().snapshotState.draftBaseline?.runtimeProfiles).toHaveLength(2);
  } finally {
    await s.dispose();
  }
});

test.each(["open", "closed"])(
  "a runner that is forgotten while Settings is %s takes only its own edits with it",
  async (settings) => {
    const s = setup();
    try {
      await s.open();
      await s.edit((draft) => editProfiles(editDays(draft)));
      expect(s.latest().owner).toBe(s.studio.runnerId);
      if (settings === "open") await s.change("forgotten");
      else await s.closeAndReopen("forgotten");
      await waitFor(() =>
        expect(s.latest().draft?.runtimeProfiles).toEqual(s.onEmbedded.runtimeProfiles),
      );
      expect(s.latest()).toMatchObject({
        runnerId: TEST_RUNNER_ID,
        owner: null,
        machineDirty: false,
        doneVisibleDays: s.savedDays + 1,
      });
      expect(s.latest().machine.ready).toBe(true);
      expect(s.latest().snapshotState.settingsError).toBeNull();
    } finally {
      await s.dispose();
    }
  },
);
