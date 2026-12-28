import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { createHostRuntimeServiceTestDouble } from "../../test-support/host-runtime-service-test-double";
import { createWorkspaceSettingsServiceTestDouble } from "../../test-support/service-test-doubles";
import {
  DEFAULT_GLOBAL_GIT_CONFIG,
  settingsSnapshotSchema,
  type SidebarSessionGrouping,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostRuntimeService } from "../../application/runtimes/host-runtime-service";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../router/host-command-router";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

import { createWorkspaceSettingsCommandHandlers } from "./workspace-settings-command-handlers";

const createHostCommandRouter = (input: Omit<CreateHostCommandRouterInput, "runnerId">) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

describe("createWorkspaceSettingsCommandHandlers", () => {
  test("validates sidebar grouping before dispatch and returns the saved mode", async () => {
    const snapshot = settingsSnapshotSchema.parse({
      theme: "light",
      git: DEFAULT_GLOBAL_GIT_CONFIG,
      appearance: { sidebarSessionGrouping: "none" },
      workspaces: {},
      globalPromptOverrides: {},
      globalPromptAppends: {},
    });
    const calls: SidebarSessionGrouping[] = [];
    const service = createWorkspaceSettingsServiceTestDouble({
      updateSidebarSessionGrouping(grouping) {
        calls.push(grouping);
        return Effect.succeed(snapshot.appearance.sidebarSessionGrouping);
      },
    });
    const router = createHostCommandRouter({
      handlers: createWorkspaceSettingsCommandHandlers(
        service,
        createHostRuntimeServiceTestDouble(),
      ),
    });
    expect(
      await invokeHostCommand(router, "workspace_update_sidebar_session_grouping", {
        grouping: "none",
      }),
    ).toEqual(snapshot.appearance.sidebarSessionGrouping);
    await expect(
      invokeHostCommand(router, "workspace_update_sidebar_session_grouping", { grouping: "role" }),
    ).rejects.toThrow(/expected one of/);
    await expect(
      invokeHostCommand(router, "workspace_update_sidebar_session_grouping", {}),
    ).rejects.toThrow(/expects argument 'grouping'/);
    expect(calls).toEqual(["none"]);
  });

  test("rejects malformed settings command arguments", async () => {
    const router = createHostCommandRouter({
      handlers: createWorkspaceSettingsCommandHandlers(
        createWorkspaceSettingsServiceTestDouble({}),
        createHostRuntimeServiceTestDouble(),
      ),
    });
    await expect(
      invokeHostCommand(router, "workspace_get_settings_snapshot", { extra: true }),
    ).rejects.toThrow(/workspace_get_settings_snapshot input is invalid.*extra/);
    await expect(invokeHostCommand(router, "workspace_save_settings_snapshot")).rejects.toThrow(
      "workspace_save_settings_snapshot input is invalid",
    );
    await expect(
      invokeHostCommand(router, "workspace_save_settings_snapshot", {
        snapshot: { global: { appearance: { horizontalScrollbarVisibility: "auto" } } },
      }),
    ).rejects.toThrow(
      /Invalid option[\s\S]*snapshot.global.appearance.horizontalScrollbarVisibility/,
    );
    await expect(invokeHostCommand(router, "set_theme", { theme: "blue" })).rejects.toThrow(
      /config: Invalid option.*\(found "blue"\)/,
    );
    await expect(
      invokeHostCommand(router, "workspace_update_kanban_task_card_view", {
        taskCardView: "dense",
      }),
    ).rejects.toThrow(/config: Invalid option.*\(found "dense"\)/);
    await expect(invokeHostCommand(router, "workspace_select")).rejects.toThrow(
      "workspace_select expects argument 'workspaceId'.",
    );
    await expect(
      invokeHostCommand(router, "workspace_replace_agent_studio_state", {
        workspaceId: "repo",
        state: { openTaskIds: [42] },
      }),
    ).rejects.toThrow("workspace_replace_agent_studio_state state is invalid");
  });

  test("previews runtime impact and validates the save confirmation", async () => {
    const snapshot = {
      global: { agentRuntimes: { opencode: { enabled: false, executablePath: "/bin/opencode" } } },
    };
    const impact = {
      kinds: [
        {
          kind: "opencode" as const,
          runtimeId: "runtime-1",
          effect: "stop" as const,
          oldExecutablePath: "/bin/opencode",
          newExecutablePath: null,
        },
      ],
      workspaces: [],
      confirmation: "confirmation-1",
    };
    const previewed: Parameters<HostRuntimeService["previewSettings"]>[0][] = [];
    const saved: Parameters<HostRuntimeService["saveSettings"]>[0][] = [];
    const router = createHostCommandRouter({
      handlers: createWorkspaceSettingsCommandHandlers(
        createWorkspaceSettingsServiceTestDouble({}),
        createHostRuntimeServiceTestDouble({
          previewSettings: (input) =>
            Effect.sync(() => {
              previewed.push(input);
              return { impact };
            }),
          saveSettings: (input) =>
            Effect.sync(() => {
              saved.push(input);
              return {
                type: "saved" as const,
                shared: "saved" as const,
                preferences: "saved" as const,
                workspaces: [],
                runtimeApplications: [],
              };
            }),
        }),
      ),
    });
    await expect(
      invokeHostCommand(router, "workspace_preview_settings_snapshot_runtime", { snapshot }),
    ).resolves.toEqual({ impact });
    expect(previewed).toHaveLength(1);
    expect(previewed[0]?.global?.agentRuntimes?.opencode).toMatchObject({
      enabled: false,
      executablePath: "/bin/opencode",
    });
    await expect(
      invokeHostCommand(router, "workspace_preview_settings_snapshot_runtime"),
    ).rejects.toThrow("workspace_preview_settings_snapshot_runtime input is invalid");
    await expect(
      invokeHostCommand(router, "workspace_save_settings_snapshot", {
        snapshot,
        runtimeConfirmation: 42,
      }),
    ).rejects.toThrow(/expected string[\s\S]*runtimeConfirmation/);
    expect(previewed).toHaveLength(1);
    const { confirmation: runtimeConfirmation } = impact;
    await invokeHostCommand(router, "workspace_save_settings_snapshot", {
      snapshot,
      runtimeConfirmation,
    });
    expect(saved).toEqual([{ snapshot: previewed[0]!, runtimeConfirmation }]);
  });
});
