import { testRunnerServices } from "./test-support/runner-services";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  REMOTE_BASELINE_CAPABILITIES,
  REMOTE_MODEL_SETTINGS_CAPABILITY,
  REMOTE_RUNNER_FAVORITES_CAPABILITY,
  REMOTE_PROTOCOL_VERSION,
  type AgentModelFavorite,
  type RemoteConnectionRequest,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createSqliteModelSettingsStore } from "../../host/src/adapters/sqlite/sqlite-model-settings-store";
import { createNotificationStream } from "../../host/src/application/notifications/notification-stream";
import { createModelSettingsService } from "../../host/src/application/models/model-settings-service";
import { createModelSettingsCommandHandlers } from "../../host/src/interface/commands/model-settings-command-handlers";
import { createEffectHostCommandRouter } from "../../host/src/interface/router/host-command-router";
import { TEST_RUNNER_ID } from "../../host/src/test-support/runner-id";
import { createSharedSettingsFixture } from "../../host/src/test-support/shared-settings-fixture";
import { openRemoteChannelClient } from "./host-channel.test-support";
import { testRemoteHostServices } from "./remote-host-services.test-support";
import { createHostCommandLifetime } from "./host-command-lifetime";
import { hostWebSocketHandler } from "./host-websocket-handler";
import { startNodeFetchServer } from "./node-fetch-server";
import { admittedWorkOptions } from "./remote-approval.test-support";
import { createRemoteWorkInterface } from "./remote-work-interface";

test("an older client keeps its favorites and cannot use the shared model settings", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "openducktor-remote-favorites-"));
  const shared = await createSharedSettingsFixture({
    configPath: path.join(tempDir, "config.json"),
  });
  const modelSettings = createModelSettingsService({
    store: createSqliteModelSettingsStore(shared.manager.withHostDatabase),
    publish: () => {},
    notify: () => Effect.void,
  });
  const favorite: AgentModelFavorite = {
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    providerId: "codex",
    modelId: "gpt-6.3-astra",
  };
  const handlers = createModelSettingsCommandHandlers(modelSettings, () =>
    Effect.succeed({ repositories: [], failures: [] }),
  );
  const router = createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers,
  });
  const commands = createHostCommandLifetime(router);
  const notifications = createNotificationStream();
  const work = createRemoteWorkInterface(
    {
      ...router,
      ...testRemoteHostServices(),
      dispatch: commands.dispatch,
      hostInstanceId: "host-favorites-test",
      notificationStream: notifications,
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
    const older = await connectClient([REMOTE_RUNNER_FAVORITES_CAPABILITY]);
    const invoke = (client: typeof older, command: string, args = {}) =>
      client.request({ method: "invoke", command, args });
    try {
      const added = await invoke(older, "workspace_update_agent_model_favorites", {
        change: { target: favorite, favorite: true },
      });
      expect(JSON.parse(added.body ?? "null")).toEqual([favorite]);
      const list = await invoke(older, "workspace_update_agent_model_favorites", {
        favorites: [favorite],
      });
      expect(list.header.type).toBe("error");
      expect((await invoke(older, "model_settings_read")).header.type).toBe("error");
    } finally {
      await older.close();
    }

    const current = await connectClient([REMOTE_MODEL_SETTINGS_CAPABILITY]);
    try {
      const settings = await invoke(current, "model_settings_read");
      const { runnerId: _runnerId, ...model } = favorite;
      expect(JSON.parse(settings.body ?? "null").levels).toEqual([
        { runnerId: null, choices: [{ ...model, favorite: true }], agentDefaults: {} },
      ]);
    } finally {
      await current.close();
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
