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
import { selectedRunnerId } from "../../ports/runner-registry-port";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import {
  createTestRunnerProfileSettings,
  defaultRuntimeProfilesFromAgentRuntimes,
} from "../../test-support/runtime-profile-test-support";
import { createSharedSettingsFixture } from "../../test-support/shared-settings-fixture";
import { builtinTaskWorkflows, testWorkflowSettings } from "../../test-support/task-workflows";
import { createFavoriteModelReader } from "./favorite-models";
import { createWorkspaceSettingsService } from "./workspace-settings-service";
import { serviceOnTestRunner } from "../../test-support/test-runner";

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

const catalogOf = (modelId: string) => ({
  models: [
    {
      id: modelId,
      modelId,
      aliases: ["previous"],
      providerId: "codex",
      providerName: "Codex",
      modelName: modelId,
      variants: [],
    },
  ],
  defaultModelsByProvider: { codex: modelId },
});

const withFavoritesFixture = async (
  profiles: readonly RuntimeProfileSettings[],
  run: (ctx: {
    service: ReturnType<typeof createWorkspaceSettingsService>;
    reload: (
      nextProfiles?: readonly RuntimeProfileSettings[],
    ) => ReturnType<typeof createWorkspaceSettingsService>;
  }) => Promise<void>,
  beforeCatalog: Effect.Effect<void> = Effect.void,
): Promise<void> => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "openducktor-profile-favorites-"));
  const configPath = path.join(tempDir, "config.json");
  const fixture = await createSharedSettingsFixture({ configPath });
  const buildService = (
    activeProfiles: readonly RuntimeProfileSettings[],
    settingsConfig = fixture.settingsConfig,
  ) => {
    const settings = createTestRunnerProfileSettings(fixture.runnerSettings, {
      profiles: activeProfiles,
    });
    return serviceOnTestRunner(
      createWorkspaceSettingsService(
        settingsConfig,
        {
          favoriteModels: () => beforeCatalog.pipe(Effect.as(catalogOf("gpt"))),
          checkouts: fixture.checkouts,
          runnerSettings: settings.runnerSettings,
          filesystem: createFilesystemAdapter(),
        },
        testWorkflowSettings(builtinTaskWorkflows),
        createRepositoryFilesAdapter(),
        settings.runtimeProfiles,
      ),
    );
  };

  try {
    await run({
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

  const target: AgentModelFavorite = {
    runnerId: TEST_RUNNER_ID,
    runtimeKind: "codex",
    providerId: "codex",
    modelId: "gpt",
  };
  test("canonicalizes aliases and keeps equal models on other runners and profiles across restarts", async () => {
    await withFavoritesFixture(baseProfiles, async ({ service, reload }) => {
      const otherRunner = { ...target, runnerId: crypto.randomUUID() };
      const work = { ...target, runtimeProfileId: codexWorkProfile.id };
      const star = (entry: AgentModelFavorite) =>
        Effect.runPromise(service.updateAgentModelFavorites({ target: entry, favorite: true }));
      expect(await star({ ...target, modelId: "previous", runtimeProfileId: "codex" })).toEqual([
        target,
      ]);
      await star(target);
      await star(work);
      await star(otherRunner);
      const restarted = reload();
      expect(
        (await Effect.runPromise(restarted.getSettingsSnapshot())).agentModelFavorites,
      ).toEqual([target, work, otherRunner]);
      expect(
        await Effect.runPromise(restarted.updateAgentModelFavorites({ target, favorite: false })),
      ).toEqual([work, otherRunner]);
    });
  });
  test("a remote model check does not hold a theme change on the same host", async () => {
    const reading = Promise.withResolvers<void>();
    const catalog = Promise.withResolvers<void>();
    await withFavoritesFixture(
      baseProfiles,
      async ({ service, reload }) => {
        const favorite = Effect.runPromise(
          service.updateAgentModelFavorites({ target, favorite: true }),
        );
        await reading.promise;
        try {
          await Effect.runPromise(service.setTheme("dark").pipe(Effect.timeout(1500)));
        } finally {
          catalog.resolve();
          await favorite;
        }
        expect(await Effect.runPromise(reload().getSettingsSnapshot())).toMatchObject({
          theme: "dark",
          agentModelFavorites: [target],
        });
      },
      Effect.promise(() => {
        reading.resolve();
        return catalog.promise;
      }),
    );
  });

  test("a prepared settings save preserves a star added before it commits", async () => {
    await withFavoritesFixture(baseProfiles, async ({ service, reload }) => {
      const prepared = await Effect.runPromise(
        service.prepareSettingsSnapshot({ global: { chat: { showThinkingMessages: true } } }),
      );
      await Effect.runPromise(reload().updateAgentModelFavorites({ target, favorite: true }));
      await Effect.runPromise(service.saveSettingsSnapshotWith(prepared, (write) => write));

      expect(await Effect.runPromise(reload().getSettingsSnapshot())).toMatchObject({
        chat: { showThinkingMessages: true },
        agentModelFavorites: [target],
      });
    });
  });

  test("two writers merge the latest saved preferences without erasing a concurrent star", async () => {
    await withFavoritesFixture(baseProfiles, async ({ service, reload }) => {
      const work = { ...target, runtimeProfileId: codexWorkProfile.id };
      const peer = reload();
      await Promise.all([
        Effect.runPromise(service.updateAgentModelFavorites({ target, favorite: true })),
        Effect.runPromise(peer.updateAgentModelFavorites({ target: work, favorite: true })),
      ]);
      const saved = await Effect.runPromise(reload().getSettingsSnapshot());
      expect(saved.agentModelFavorites).toHaveLength(2);
      expect(saved.agentModelFavorites).toContainEqual(target);
      expect(saved.agentModelFavorites).toContainEqual(work);
    });
  });
  test("requires an available model to add a star and removes an exact saved key after profile removal", async () => {
    await withFavoritesFixture(baseProfiles, async ({ service, reload }) => {
      const work = { ...target, runtimeProfileId: codexWorkProfile.id };
      await Effect.runPromise(service.updateAgentModelFavorites({ target: work, favorite: true }));
      const next = reload(baseProfiles.filter((row) => row.id !== work.runtimeProfileId));
      await expect(
        Effect.runPromise(
          next.updateAgentModelFavorites({
            target: { ...target, modelId: "missing" },
            favorite: true,
          }),
        ),
      ).rejects.toThrow("unavailable");
      expect((await Effect.runPromise(next.getSettingsSnapshot())).agentModelFavorites).toEqual([
        work,
      ]);
      expect(
        await Effect.runPromise(next.updateAgentModelFavorites({ target: work, favorite: false })),
      ).toEqual([]);
    });
  });
});

test("a favorite uses only an open, bound checkout on the runner of its enabled profile", async () => {
  const runnerId = crypto.randomUUID();
  const { registry } = createTestRunnerRegistry([
    { runnerId: TEST_RUNNER_ID, workspaceId: "local" },
    { runnerId, workspaceId: "closed" },
    { runnerId, workspaceId: "first" },
    { runnerId, workspaceId: "second" },
  ]);
  let activeWorkspace = "second";
  const workspaceOrder = ["closed", "local", "first", "second"];
  const models = new Map([
    [`/${runnerId}/first`, "first-model"],
    [`/${runnerId}/second`, "second-model"],
  ]);
  const read = createFavoriteModelReader({
    registry,
    runtimeProfiles: {
      listActiveProfiles: () =>
        selectedRunnerId.pipe(
          Effect.map((id) =>
            id === runnerId ? [codexWorkProfile, { ...claudeWorkProfile, enabled: false }] : [],
          ),
        ),
    },
    settings: {
      readWorkspaceCatalogSnapshot: () =>
        Effect.succeed({
          catalogRevision: 1,
          activeWorkspace,
          workspaceOrder,
          workspaces: workspaceOrder.map((workspaceId) => ({
            workspaceId,
            workspaceName: workspaceId,
            closed: workspaceId === "closed",
          })),
        }),
    },
    runnerSettings: {
      readValues: () =>
        selectedRunnerId.pipe(
          Effect.map((id) => ({
            runnerId: id,
            runtimes: new Map(),
            checkouts: new Map(
              workspaceOrder.map((workspaceId) => [
                workspaceId,
                {
                  repoPath: `/${id}/${workspaceId}`,
                  worktreeBasePath: null,
                  defaultWorktreeBasePath: "/trees",
                  effectiveWorktreeBasePath: "/trees",
                },
              ]),
            ),
          })),
        ),
    },
    previewModels: ({ repoPath }) => {
      const model = models.get(repoPath);
      if (!model) return Effect.die(new Error(`Unexpected preview on ${repoPath}`));
      return Effect.succeed({ models: { status: "available", catalog: catalogOf(model) } });
    },
  });
  const target = {
    runnerId,
    providerId: "codex",
    runtimeKind: "codex",
    runtimeProfileId: codexWorkProfile.id,
    modelId: "gpt",
  } as const;
  expect((await Effect.runPromise(read(target))).defaultModelsByProvider.codex).toBe(
    "second-model",
  );
  activeWorkspace = "local";
  expect((await Effect.runPromise(read(target))).defaultModelsByProvider.codex).toBe("first-model");
  await expect(
    Effect.runPromise(
      read({ ...target, runtimeKind: "claude", runtimeProfileId: claudeWorkProfile.id }),
    ),
  ).rejects.toThrow("Enable and configure");
});
