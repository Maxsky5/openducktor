import { noModelSettings } from "../../test-support/model-settings-test-doubles";
import { createFilesystemAdapter } from "../../adapters/filesystem/filesystem-adapter";
import { createRepositoryFilesAdapter } from "../../adapters/filesystem/repository-files-adapter";
import { testWorkflowSettings } from "../../test-support/task-workflows";
import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { createSettingsConfigAdapter } from "../../adapters/settings/settings-config-adapter";
import { hostPreferencesSchema } from "../../config/global-config";
import { createSharedSettingsFixture } from "../../test-support/shared-settings-fixture";
import { createTestRunnerProfileSettings } from "../../test-support/runtime-profile-test-support";
import { createWorkspaceSettingsService } from "./workspace-settings-service";

type SharedSettingsFixture = Awaited<ReturnType<typeof createSharedSettingsFixture>>;

const withConfigFile = async (
  run: (configPath: string, fixture: SharedSettingsFixture) => Promise<void>,
) => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "odt-host-identity-"));
  const configPath = path.join(tempDir, "config.json");
  const fixture = await createSharedSettingsFixture({ configPath });
  try {
    await run(configPath, fixture);
  } finally {
    await fixture.cleanup();
    await rm(tempDir, { recursive: true, force: true });
  }
};

const startHost = (configPath: string, fixture: SharedSettingsFixture) => {
  const settingsConfig = createSettingsConfigAdapter({
    configPath,
    sharedSettings: fixture.database,
  });
  const runner = createTestRunnerProfileSettings(fixture.runnerSettings, {
    runnerValues: fixture.runnerSettings,
  });
  return createWorkspaceSettingsService(
    settingsConfig,
    {
      checkouts: fixture.checkouts,
      runnerSettings: runner.runnerSettings,
      filesystem: createFilesystemAdapter(),
    },
    testWorkflowSettings(),
    createRepositoryFilesAdapter(),
    runner.runtimeProfiles,
    noModelSettings,
  );
};

const readFileConfig = async (configPath: string) =>
  hostPreferencesSchema.parse(JSON.parse(await readFile(configPath, "utf8")));

describe("host remote control settings", () => {
  test("keeps remote control settings after a restart", async () => {
    await withConfigFile(async (configPath, fixture) => {
      expect(
        await Effect.runPromise(startHost(configPath, fixture).readRemoteAccessSettings()),
      ).toEqual({
        enabled: false,
        configuration: null,
      });
      const settings = {
        enabled: true,
        configuration: { listenHost: "192.168.1.9", listenPort: 14328 },
      };
      await Effect.runPromise(startHost(configPath, fixture).saveRemoteAccessSettings(settings));
      expect(
        await Effect.runPromise(startHost(configPath, fixture).readRemoteAccessSettings()),
      ).toEqual(settings);
      expect((await Effect.runPromise(fixture.database.readConfig()))?.remoteAccess).toEqual(
        settings,
      );
    });
  });

  test("keeps the other settings when it saves remote control", async () => {
    await withConfigFile(async (configPath, fixture) => {
      const service = startHost(configPath, fixture);
      await Effect.runPromise(service.setTheme("dark"));
      await Effect.runPromise(
        service.saveRemoteAccessSettings({
          enabled: false,
          configuration: { listenHost: "10.0.0.4", listenPort: 51_234 },
        }),
      );
      const saved = await readFileConfig(configPath);
      expect(saved.theme).toBe("dark");
    });
  });

  test("refuses a saved listener without a fixed port", async () => {
    await withConfigFile(async (configPath, fixture) => {
      const service = startHost(configPath, fixture);
      const result = await Effect.runPromise(
        Effect.result(
          service.saveRemoteAccessSettings({
            enabled: true,
            configuration: { listenHost: "192.168.1.9", listenPort: 0 },
          }),
        ),
      );
      expect(result._tag).toBe("Failure");
      expect(await Effect.runPromise(service.readRemoteAccessSettings())).toEqual({
        enabled: false,
        configuration: null,
      });
    });
  });
});
