import { testRunnerServices } from "./test-support/runner-services";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  REMOTE_BASELINE_CAPABILITIES,
  REMOTE_MODEL_FAVORITE_PROFILES_CAPABILITY,
  REMOTE_RUNNER_FAVORITES_CAPABILITY,
  REMOTE_PROTOCOL_VERSION,
  type AgentModelFavorite,
  type RemoteConnectionRequest,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { type TaskAssetReadService } from "@openducktor/host";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../host/src/adapters/filesystem/filesystem-adapter";
import { createRepositoryFilesAdapter } from "../../host/src/adapters/filesystem/repository-files-adapter";
import { createNotificationStream } from "../../host/src/application/notifications/notification-stream";
import { createWorkspaceSettingsService } from "../../host/src/application/workspaces/workspace-settings-service";
import { createDefaultGlobalConfig } from "../../host/src/config/global-config";
import { createTaskEventStream } from "../../host/src/events/task-event-stream";
import { createWorkspaceSettingsCommandHandlers } from "../../host/src/interface/commands/workspace-settings-command-handlers";
import { createEffectHostCommandRouter } from "../../host/src/interface/router/host-command-router";
import { TEST_RUNNER_ID } from "../../host/src/test-support/runner-id";
import {
  createTestRunnerProfileSettings,
  defaultRuntimeProfilesFromAgentRuntimes,
} from "../../host/src/test-support/runtime-profile-test-support";
import { createSharedSettingsFixture } from "../../host/src/test-support/shared-settings-fixture";
import {
  builtinTaskWorkflows,
  testWorkflowSettings,
} from "../../host/src/test-support/task-workflows";
import { openRemoteChannelClient } from "./host-channel.test-support";
import { BufferedHostEventBus } from "./host-event-bus";
import { createHostCommandLifetime } from "./host-command-lifetime";
import { hostWebSocketHandler } from "./host-websocket-handler";
import { startNodeFetchServer } from "./node-fetch-server";
import { admittedWorkOptions } from "./remote-approval.test-support";
import { createRemoteWorkInterface } from "./remote-work-interface";

const codexWorkProfile: RuntimeProfileSettings = {
  id: "codex:work",
  runtimeKind: "codex",
  name: "Work",
  enabled: true,
  executablePath: "/bin/codex",
  loginFolder: null,
  arguments: [],
  environment: [],
};

test("remote host shields named-profile favorites from clients without model.favorite_profiles.v1", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "openducktor-remote-favorites-"));
  const configPath = path.join(tempDir, "config.json");
  const shared = await createSharedSettingsFixture({ configPath });
  const profiles = [
    ...defaultRuntimeProfilesFromAgentRuntimes(createDefaultGlobalConfig().agentRuntimes),
    codexWorkProfile,
  ];
  const profileSettings = createTestRunnerProfileSettings(shared.runnerSettings, { profiles });
  const workspaceSettings = createWorkspaceSettingsService(
    shared.settingsConfig,
    {
      runnerId: TEST_RUNNER_ID,
      checkouts: shared.checkouts,
      runnerSettings: profileSettings.runnerSettings,
      filesystem: createFilesystemAdapter(),
    },
    testWorkflowSettings(builtinTaskWorkflows),
    createRepositoryFilesAdapter(),
    profileSettings.runtimeProfiles,
  );

  const defaultCodex: AgentModelFavorite = {
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    providerId: "codex",
    modelId: "gpt-6.3-astra",
  };
  const workCodexAstra: AgentModelFavorite = {
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    runtimeProfileId: "codex:work",
    providerId: "codex",
    modelId: "gpt-6.3-astra",
  };
  const workCodexO3: AgentModelFavorite = {
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    runtimeProfileId: "codex:work",
    providerId: "codex",
    modelId: "o3",
  };
  const defaultClaude: AgentModelFavorite = {
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "claude",
    providerId: "anthropic",
    modelId: "claude-sonnet",
  };

  await Effect.runPromise(
    shared.settingsConfig.updatePreferences((current) => ({
      ...current,
      agentModelFavorites: [defaultCodex, workCodexAstra, workCodexO3],
    })),
  );

  const handlers = createWorkspaceSettingsCommandHandlers(workspaceSettings, {
    previewSettings: () => Effect.die("Unexpected previewSettings call."),
    saveSettings: () => Effect.die("Unexpected saveSettings call."),
  });
  const router = createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers,
  });
  const commands = createHostCommandLifetime(router);
  const notifications = createNotificationStream();
  const work = createRemoteWorkInterface(
    {
      ...router,
      dispatch: commands.dispatch,
      hostInstanceId: "host-favorites-test",
      hostSettings: workspaceSettings,
      taskEventStream: createTaskEventStream({ reporter: { report: () => {} } }),
      notificationStream: notifications,
      taskAssetReadService: {
        read: () => Effect.succeed(null),
        readBatch: () => Effect.succeed({ kind: "missing", assetIds: [] }),
      } satisfies TaskAssetReadService,
      eventBus: new BufferedHostEventBus({ report: () => {} }),
      ...testRunnerServices(),
    },
    {
      shell: "electron",
      appVersion: "host-test",
      hostId: "20000000-0000-4000-8000-000000000001",
      ...admittedWorkOptions(),
      listenHost: "127.0.0.1",
      publicEndpoint: "https://machine.test/api/remote",
      logger: { error: () => Effect.void, info: () => Effect.void, success: () => Effect.void },
      reportFailure: (cause) => {
        throw cause;
      },
    },
  );
  const server = await startNodeFetchServer({
    hostname: "127.0.0.1",
    port: 0,
    fetch: work.handle,
    websocket: hostWebSocketHandler,
    onError: (cause) => {
      throw cause;
    },
  });
  const base = `http://127.0.0.1:${server.port}/api/remote`;

  const connectClient = async (optionalCapabilities: string[]) => {
    const request: RemoteConnectionRequest = {
      clientKind: "mobile",
      appVersion: "mobile-test",
      supportedProtocolVersions: [REMOTE_PROTOCOL_VERSION],
      requiredCapabilities: [...REMOTE_BASELINE_CAPABILITIES],
      optionalCapabilities,
    };
    const response = await fetch(`${base}/connections`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    const accepted = await response.json();
    expect(accepted.status).toBe("accepted");
    return openRemoteChannelClient(base, {
      connectionId: accepted.connectionId,
      connectionToken: accepted.connectionToken,
    });
  };

  try {
    // Legacy client without model.favorite_profiles.v1 reads and updates only default favorites.
    const legacyClient = await connectClient([REMOTE_RUNNER_FAVORITES_CAPABILITY]);
    try {
      const snapshotReply = await legacyClient.request({
        method: "invoke",
        command: "workspace_get_settings_snapshot",
        args: {},
      });
      expect(snapshotReply.header.type).toBe("result");
      const legacySnapshot = JSON.parse(snapshotReply.body ?? "null");
      expect(legacySnapshot.agentModelFavorites).toEqual([defaultCodex]);

      const updateReply = await legacyClient.request({
        method: "invoke",
        command: "workspace_update_agent_model_favorites",
        args: { favorites: [defaultClaude] },
      });
      expect(updateReply.header.type).toBe("error");
      const named = await legacyClient.request({
        method: "invoke",
        command: "workspace_update_agent_model_favorites",
        args: { change: { target: workCodexAstra, favorite: false } },
      });
      expect(named.header.type).toBe("error");
      const remove = await legacyClient.request({
        method: "invoke",
        command: "workspace_update_agent_model_favorites",
        args: { change: { target: defaultCodex, favorite: false } },
      });
      expect(remove.header.type).toBe("result");
      expect(JSON.parse(remove.body ?? "null")).toEqual([]);

      const persistedAfterLegacy = (
        await Effect.runPromise(workspaceSettings.getSettingsSnapshot())
      ).agentModelFavorites;
      expect(persistedAfterLegacy).toEqual([workCodexAstra, workCodexO3]);
    } finally {
      await legacyClient.close();
    }

    // Newer client with model.favorite_profiles.v1 sees every profile.
    const modernClient = await connectClient([
      REMOTE_MODEL_FAVORITE_PROFILES_CAPABILITY,
      REMOTE_RUNNER_FAVORITES_CAPABILITY,
    ]);
    try {
      const snapshotReply = await modernClient.request({
        method: "invoke",
        command: "workspace_get_settings_snapshot",
        args: {},
      });
      expect(snapshotReply.header.type).toBe("result");
      const modernSnapshot = JSON.parse(snapshotReply.body ?? "null");
      expect(modernSnapshot.agentModelFavorites).toEqual([workCodexAstra, workCodexO3]);

      const updateReply = await modernClient.request({
        method: "invoke",
        command: "workspace_update_agent_model_favorites",
        args: { change: { target: workCodexAstra, favorite: false } },
      });
      expect(updateReply.header.type).toBe("result");
      expect(JSON.parse(updateReply.body ?? "null")).toEqual([workCodexO3]);
      expect(
        (await Effect.runPromise(workspaceSettings.getSettingsSnapshot())).agentModelFavorites,
      ).toEqual([workCodexO3]);
    } finally {
      await modernClient.close();
    }
  } finally {
    work.close();
    await server.stop(true);
    await Effect.runPromise(commands.drain());
    await Effect.runPromise(notifications.dispose());
    await shared.cleanup();
    await rm(tempDir, { recursive: true, force: true });
  }
});
