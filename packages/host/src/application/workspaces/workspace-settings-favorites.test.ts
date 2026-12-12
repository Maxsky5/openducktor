import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentModelFavorite, RuntimeProfileSettings } from "@openducktor/contracts";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../adapters/filesystem/filesystem-adapter";
import { createRepositoryFilesAdapter } from "../../adapters/filesystem/repository-files-adapter";
import { createSettingsConfigAdapter } from "../../adapters/settings/settings-config-adapter";
import { createDefaultGlobalConfig } from "../../config/global-config";
import type { StoredRuntimeProfile } from "../../ports/runtime-profile-store-port";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import {
  createTestRunnerProfileSettings,
  defaultRuntimeProfilesFromAgentRuntimes,
} from "../../test-support/runtime-profile-test-support";
import { createSharedSettingsFixture } from "../../test-support/shared-settings-fixture";
import { builtinTaskWorkflows, testWorkflowSettings } from "../../test-support/task-workflows";
import { createWorkspaceSettingsService } from "./workspace-settings-service";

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

const claudeWorkProfile: RuntimeProfileSettings = {
  id: "claude:work",
  runtimeKind: "claude",
  name: "Claude Work",
  enabled: true,
  executablePath: "/bin/claude",
  loginFolder: null,
  arguments: [],
  environment: [],
};

const withFavoritesFixture = async (
  profiles: readonly (RuntimeProfileSettings | StoredRuntimeProfile)[],
  run: (ctx: {
    configPath: string;
    service: ReturnType<typeof createWorkspaceSettingsService>;
    reload: (
      nextProfiles?: readonly (RuntimeProfileSettings | StoredRuntimeProfile)[],
    ) => ReturnType<typeof createWorkspaceSettingsService>;
  }) => Promise<void>,
): Promise<void> => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "openducktor-profile-favorites-"));
  const configPath = path.join(tempDir, "config.json");
  const fixture = await createSharedSettingsFixture({ configPath });
  const buildService = (
    activeProfiles: readonly (RuntimeProfileSettings | StoredRuntimeProfile)[],
    settingsConfig = fixture.settingsConfig,
  ) => {
    const settings = createTestRunnerProfileSettings(fixture.runnerSettings, {
      profiles: activeProfiles,
    });
    return createWorkspaceSettingsService(
      settingsConfig,
      {
        runnerId: TEST_RUNNER_ID,
        checkouts: fixture.checkouts,
        runnerSettings: settings.runnerSettings,
        filesystem: createFilesystemAdapter(),
      },
      testWorkflowSettings(builtinTaskWorkflows),
      createRepositoryFilesAdapter(),
      settings.runtimeProfiles,
    );
  };

  try {
    await run({
      configPath,
      service: buildService(profiles),
      reload: (nextProfiles = profiles) =>
        buildService(
          nextProfiles,
          createSettingsConfigAdapter({ configPath, sharedSettings: fixture.database }),
        ),
    });
  } finally {
    await fixture.cleanup();
    await rm(tempDir, { recursive: true, force: true });
  }
};

describe("workspace settings agent model favorites", () => {
  const baseProfiles = [
    ...defaultRuntimeProfilesFromAgentRuntimes(createDefaultGlobalConfig().agentRuntimes),
    codexWorkProfile,
    claudeWorkProfile,
  ];

  test("persists canonical per-profile favorites across restarts and validates profile ownership", async () => {
    await withFavoritesFixture(baseProfiles, async ({ service, reload }) => {
      const saved = await Effect.runPromise(
        service.updateAgentModelFavorites([
          {
            runtimeKind: "codex",
            runtimeProfileId: "codex",
            providerId: "codex",
            modelId: "gpt-6.3-astra",
          },
          { runtimeKind: "codex", providerId: "codex", modelId: "gpt-6.3-astra" },
          {
            runtimeKind: "codex",
            runtimeProfileId: "codex:work",
            providerId: "codex",
            modelId: "gpt-6.3-astra",
          },
        ]),
      );

      expect(saved).toEqual([
        { runtimeKind: "codex", providerId: "codex", modelId: "gpt-6.3-astra" },
        {
          runtimeKind: "codex",
          runtimeProfileId: "codex:work",
          providerId: "codex",
          modelId: "gpt-6.3-astra",
        },
      ]);
      expect((await Effect.runPromise(reload().getSettingsSnapshot())).agentModelFavorites).toEqual(
        saved,
      );

      await expect(
        Effect.runPromise(
          service.updateAgentModelFavorites([
            {
              runtimeKind: "codex",
              runtimeProfileId: "claude:work",
              providerId: "codex",
              modelId: "gpt-6.3-astra",
            },
          ]),
        ),
      ).rejects.toThrow('Runtime profile "Claude Work" belongs to claude, not codex.');

      await expect(
        Effect.runPromise(
          service.updateAgentModelFavorites([
            {
              runtimeKind: "codex",
              runtimeProfileId: "codex:missing",
              providerId: "codex",
              modelId: "gpt-6.3-astra",
            },
          ]),
        ),
      ).rejects.toThrow('Runtime profile "codex:missing" does not exist.');
    });
  });

  test("preserves existing favorites on a removed profile while rejecting newly added ones", async () => {
    const existingWorkFavorite: AgentModelFavorite = {
      runtimeKind: "codex",
      runtimeProfileId: "codex:work",
      providerId: "codex",
      modelId: "gpt-6.3-astra",
    };
    const defaultOpenCodeFavorite: AgentModelFavorite = {
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
    };
    const profilesWithRemovedWork: (RuntimeProfileSettings | StoredRuntimeProfile)[] = [
      ...defaultRuntimeProfilesFromAgentRuntimes(createDefaultGlobalConfig().agentRuntimes),
      { ...codexWorkProfile, createdAt: 0, removedAt: 1000, removed: true },
    ];

    await withFavoritesFixture(baseProfiles, async ({ service, reload }) => {
      await Effect.runPromise(service.updateAgentModelFavorites([existingWorkFavorite]));

      const afterProfileRemoval = reload(profilesWithRemovedWork);
      const updated = await Effect.runPromise(
        afterProfileRemoval.updateAgentModelFavorites([
          existingWorkFavorite,
          defaultOpenCodeFavorite,
        ]),
      );
      expect(updated).toEqual([existingWorkFavorite, defaultOpenCodeFavorite]);

      await expect(
        Effect.runPromise(
          afterProfileRemoval.updateAgentModelFavorites([
            existingWorkFavorite,
            {
              runtimeKind: "codex",
              runtimeProfileId: "codex:work",
              providerId: "codex",
              modelId: "o3",
            },
          ]),
        ),
      ).rejects.toThrow('Runtime profile "codex:work" does not exist.');
    });
  });

  test("preserveNamedProfiles updates only default favorites and keeps named favorites intact", async () => {
    const defaultCodex: AgentModelFavorite = {
      runtimeKind: "codex",
      providerId: "codex",
      modelId: "gpt-6.3-astra",
    };
    const workCodex: AgentModelFavorite = {
      runtimeKind: "codex",
      runtimeProfileId: "codex:work",
      providerId: "codex",
      modelId: "o3",
    };
    const defaultClaude: AgentModelFavorite = {
      runtimeKind: "claude",
      providerId: "anthropic",
      modelId: "claude-sonnet",
    };

    await withFavoritesFixture(baseProfiles, async ({ service, reload }) => {
      await Effect.runPromise(service.updateAgentModelFavorites([defaultCodex, workCodex]));

      const returnedToLegacyClient = await Effect.runPromise(
        service.updateAgentModelFavorites([defaultClaude], { preserveNamedProfiles: true }),
      );
      expect(returnedToLegacyClient).toEqual([defaultClaude]);
      expect((await Effect.runPromise(reload().getSettingsSnapshot())).agentModelFavorites).toEqual(
        [defaultClaude, workCodex],
      );

      await expect(
        Effect.runPromise(
          service.updateAgentModelFavorites([workCodex], { preserveNamedProfiles: true }),
        ),
      ).rejects.toThrow("Named runtime profile favorites require per-profile favorite support.");
    });
  });
});
