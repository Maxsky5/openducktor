import { noModelSettings } from "../../test-support/model-settings-test-doubles";
import { createRepositoryFilesAdapter } from "../filesystem/repository-files-adapter";
import { testWorkflowSettings } from "../../test-support/task-workflows";
import { withTaskWorkflowSettings } from "../../application/workspaces/task-workflow-settings";
import { withConfigCommit, withGlobalConfigCommit } from "../config/config-commit";
import { createSqliteWorkspaceSessionStore } from "../sqlite/sqlite-workspace-session-store";
import { NO_PROJECT_WORKSPACE_ID, settingsSnapshotSaveInputSchema } from "@openducktor/contracts";
import { saveSettingsSnapshot } from "../../test-support/save-settings-snapshot";
import { createSharedSettingsFixture } from "../../test-support/shared-settings-fixture";
import { createTestRunnerProfileSettings } from "../../test-support/runtime-profile-test-support";
import { createWorkspaceSettingsService } from "../../application/workspaces/workspace-settings-service";
import { createKeyboardShortcutSettingsService } from "../../application/keyboard-shortcuts/keyboard-shortcut-settings-service";
import { createOpenCodeCreationSettings } from "../../application/workspaces/opencode-creation-settings";
import { agentRuntimesReaderOf } from "../../ports/agent-runtimes-reader-port";
import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { serverConfigOf } from "../../config/server-settings";
import {
  createDefaultGlobalConfig,
  parsePersistedGlobalConfig,
  toHostPreferences,
  upgradePersistedGlobalConfigV2,
} from "../../config/global-config";
import type { ServerConfig, SharedSettingsDatabase } from "../../ports/settings-config-port";
import { SettingsFileError } from "../../effect/host-errors";
import { createFilesystemAdapter } from "../filesystem/filesystem-adapter";
import { createSettingsConfigAdapter } from "./settings-config-adapter";
import { loadLegacySettingsConfig, readSettingsConfigFile } from "./settings-config-file";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { workspaceSessionRecord } from "../../test-support/workspace-session-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { serviceOnTestRunner } from "../../test-support/test-runner";

type SettingsFixture = Awaited<ReturnType<typeof createSharedSettingsFixture>>;
/** A settings service over `settingsConfig` and the runner store of `fixture`. */
const settingsServiceOf = (
  settingsConfig: Parameters<typeof createWorkspaceSettingsService>[0],
  fixture: SettingsFixture,
) => {
  const runner = createTestRunnerProfileSettings(fixture.runnerSettings, {
    runnerValues: fixture.runnerSettings,
  });
  return serviceOnTestRunner(
    createWorkspaceSettingsService(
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
    ),
  );
};

const withTempConfig = async (run: (configPath: string) => Promise<void>): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), "odt-settings-config-"));
  try {
    await run(join(root, "config.json"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

describe("settings config files", () => {
  test("No project and its first session save together, and a refused session saves neither", async () => {
    await withTempConfig(async (configPath) => {
      const fixture = await createSharedSettingsFixture({ configPath });
      try {
        // The server wraps the settings in these layers, and each one must pass the session on.
        const settingsConfig = withConfigCommit(
          withTaskWorkflowSettings(
            withGlobalConfigCommit(fixture.settingsConfig, () => Effect.void),
            testWorkflowSettings(),
          ),
          () => Effect.void,
        );
        const service = settingsServiceOf(settingsConfig, fixture);
        const run = Effect.runPromise;
        const sessions = createSqliteWorkspaceSessionStore({
          contextProvider: fixture.manager.withDatabase,
          workspacesProvider: fixture.manager.readWorkspaces,
        });
        const names = async () =>
          (await run(service.listWorkspaces())).map(({ workspaceId }) => workspaceId);
        const before = await names();
        const session = workspaceSessionRecord("first", {
          externalSessionId: null,
          executionTarget: {
            kind: "session_folder",
            workingDirectory: "/data/session-folders/first",
            folderState: "present",
          },
        });
        const refused = {
          ...session,
          executionTarget: { kind: "local_repo_root" as const, workingDirectory: "/repo" },
        };
        await expect(run(service.ensureNoProjectWorkspace(refused))).rejects.toThrow(
          "session folder",
        );
        expect(await names()).toEqual(before);

        expect(await run(service.ensureNoProjectWorkspace(session))).toEqual({ created: true });
        expect(await names()).toEqual([...before, NO_PROJECT_WORKSPACE_ID]);
        expect(await run(sessions.listIds({ workspaceId: NO_PROJECT_WORKSPACE_ID }))).toEqual([
          "first",
        ]);
        expect(await run(service.ensureNoProjectWorkspace(session))).toEqual({ created: false });
      } finally {
        await fixture.cleanup();
      }
    });
  });

  test("shortcut preferences survive host restart and unrelated settings saves without entering shared settings", async () => {
    await withTempConfig(async (configPath) => {
      const fixture = await createSharedSettingsFixture({ configPath });
      try {
        const service = settingsServiceOf(fixture.settingsConfig, fixture);
        const shortcuts = createKeyboardShortcutSettingsService({
          settingsConfig: fixture.settingsConfig,
          publish: () => {},
        });
        const preferences = { version: 1 as const, overrides: { palette: null } };
        await Effect.runPromise(shortcuts.save(preferences));
        await Effect.runPromise(service.setTheme("dark"));
        const restarted = createKeyboardShortcutSettingsService({
          settingsConfig: createSettingsConfigAdapter({
            configPath,
            sharedSettings: fixture.database,
          }),
          publish: () => {},
        });
        expect(await Effect.runPromise(restarted.read())).toEqual(preferences);
        expect(JSON.parse(await readFile(configPath, "utf8"))).toMatchObject({
          keyboardShortcuts: preferences,
          theme: "dark",
        });
        expect(
          (await Effect.runPromise(fixture.database.readGlobalConfig())).keyboardShortcuts,
        ).toBeUndefined();
      } finally {
        await fixture.cleanup();
      }
    });
  });

  test("invalid shortcut preferences remain unchanged until an explicit reset", async () => {
    await withTempConfig(async (configPath) => {
      const fixture = await createSharedSettingsFixture({ configPath });
      try {
        const raw = JSON.parse(await readFile(configPath, "utf8"));
        await writeFile(
          configPath,
          JSON.stringify({ ...raw, keyboardShortcuts: { version: 99, overrides: {} } }),
        );
        const service = createKeyboardShortcutSettingsService({
          settingsConfig: fixture.settingsConfig,
          publish: () => {},
        });
        const result = await Effect.runPromise(Effect.result(service.read()));
        expect(result._tag).toBe("Failure");
        expect(JSON.parse(await readFile(configPath, "utf8")).keyboardShortcuts.version).toBe(99);
        await Effect.runPromise(service.save({ version: 1, overrides: {} }));
        expect(await Effect.runPromise(service.read())).toEqual({
          version: 1,
          overrides: {},
        });
      } finally {
        await fixture.cleanup();
      }
    });
  });

  test("a shared write keeps a preference edit that another host saves during the write", async () => {
    await withTempConfig(async (configPath) => {
      const shared: ServerConfig = serverConfigOf(createDefaultGlobalConfig());
      await writeFile(configPath, JSON.stringify(toHostPreferences(shared)));
      const unexpected = () => Effect.die(new Error("Unexpected shared settings read."));
      const sharedSettings: SharedSettingsDatabase = {
        withPreferenceWrite: (change) => change,
        readGlobalConfig: unexpected,
        readRepoConfig: unexpected,
        readWorkspaceCatalogSnapshot: unexpected,
        readAutopilotSettings: unexpected,
        bumpCatalogRevision: unexpected,
        readConfig: unexpected,
        updateConfig: (change) =>
          Effect.promise(async () => {
            // Another host saves its theme while this write waits for the database lock.
            const preferences = JSON.parse(await readFile(configPath, "utf8"));
            await writeFile(configPath, JSON.stringify({ ...preferences, theme: "dark" }));
            return { current: shared, next: change(shared, []), changed: true };
          }),
      };
      const adapter = createSettingsConfigAdapter({
        configPath,
        sharedSettings,
      });

      const result = await Effect.runPromise(
        adapter.applyConfigChange(
          (current) => ({ ...current, chat: { ...current.chat, showThinkingMessages: true } }),
          [],
        ),
      );

      const saved = JSON.parse(await readFile(configPath, "utf8"));
      expect(saved.theme).toBe("dark");
      expect(saved.chat.showThinkingMessages).toBe(true);
      expect(result).toMatchObject({ preferences: "saved", config: { theme: "dark" } });
    });
  });

  test("round trips OpenCode rules through Settings and resolves detached role snapshots", async () => {
    await withTempConfig(async (configPath) => {
      const fixture = await createSharedSettingsFixture({ configPath });
      try {
        const adapter = fixture.settingsConfig;
        const service = settingsServiceOf(adapter, fixture);
        const draft = await Effect.runPromise(service.getSettingsSnapshot());
        const rules = [
          { permission: "bash", pattern: "*", action: "deny" as const },
          { permission: "bash", pattern: "git ?  *", action: "allow" as const },
          { permission: "read", pattern: "~/private/*", action: "ask" as const },
        ];
        draft.agentRuntimes.opencode.defaults.rules = rules;
        draft.agentRuntimes.opencode.roleOverrides = {
          qa: { rules: [{ permission: "myserver_*", pattern: "*", action: "deny" }] },
        };
        await Effect.runPromise(
          saveSettingsSnapshot(
            service,
            settingsSnapshotSaveInputSchema.parse({
              global: {
                agentRuntimes: {
                  opencode: {
                    defaults: { rules },
                    roleOverrides: {
                      create: {
                        qa: { rules: [{ permission: "myserver_*", pattern: "*", action: "deny" }] },
                      },
                    },
                  },
                },
              },
            }),
          ),
        );
        const restartedAdapter = createSettingsConfigAdapter({
          configPath,
          sharedSettings: fixture.database,
        });
        const restartedService = settingsServiceOf(restartedAdapter, fixture);
        const loaded = await Effect.runPromise(restartedService.getSettingsSnapshot());
        expect(loaded.agentRuntimes.opencode).toEqual(draft.agentRuntimes.opencode);
        const resolver = createOpenCodeCreationSettings(agentRuntimesReaderOf(restartedAdapter));
        const qa = await Effect.runPromise(
          resolver.resolve({
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task",
            role: "qa",
          }),
        );
        expect(qa).toEqual({
          defaults: rules,
          role: draft.agentRuntimes.opencode.roleOverrides.qa!.rules,
        });
        const repository = await Effect.runPromise(
          resolver.resolve({ kind: "repository", workspaceId: "workspace-1" }),
        );
        expect(repository).toEqual({ defaults: rules, role: [] });
        loaded.agentRuntimes.opencode.defaults.rules = [];
        loaded.agentRuntimes.opencode.executablePath = "/new/opencode";
        loaded.agentRuntimes.opencode.enabled = false;
        await Effect.runPromise(
          saveSettingsSnapshot(
            restartedService,
            settingsSnapshotSaveInputSchema.parse({
              global: {
                agentRuntimes: {
                  opencode: {
                    defaults: { rules: [] },
                    executablePath: "/new/opencode",
                    enabled: false,
                  },
                },
              },
            }),
          ),
        );
        expect(qa.defaults).toEqual(rules);
        const latest = await Effect.runPromise(
          resolver.resolve({
            kind: "workflow",
            workspaceId: "workspace-1",
            taskId: "task",
            role: "qa",
          }),
        );
        expect(latest.defaults).toEqual([]);
        expect(latest.role).toEqual(qa.role);
      } finally {
        await fixture.cleanup();
      }
    });
  });

  test("scoped shared edits retain every other workspace preference", async () => {
    await withTempConfig(async (configPath) => {
      const config = createDefaultGlobalConfig();
      for (const id of ["one", "two"])
        config.workspaces[id] = repoConfigFixture({
          workspaceId: id,
          workspaceName: id,
          checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: `/${id}` } }],
          agentStudioState: { openTaskIds: [`${id}-task`] },
        });
      const fixture = await createSharedSettingsFixture({ configPath, config });
      try {
        const observed: string[][] = [];
        const adapter = withConfigCommit(fixture.settingsConfig, (config) =>
          Effect.sync(() => {
            observed.push(Object.keys(config.workspaces).sort());
          }),
        );
        await Effect.runPromise(
          adapter.updateConfig(
            (current) => {
              current.workspaces.one!.workspaceName = "Edited";
              current.workspaces.one!.agentStudioState.openTaskIds = [];
              return current;
            },
            ["one"],
          ),
        );
        await Effect.runPromise(
          adapter.updateConfig((current) => ({ ...current, theme: "dark" }), []),
        );
        const stored = await Effect.runPromise(adapter.readConfig());
        expect(stored?.workspaces.one?.workspaceName).toBe("Edited");
        expect(stored?.workspaces.one?.agentStudioState.openTaskIds).toEqual([]);
        expect(stored?.workspaces.two?.agentStudioState.openTaskIds).toEqual(["two-task"]);
        expect(stored?.theme).toBe("dark");
        expect(observed).toEqual([
          ["one", "two"],
          ["one", "two"],
        ]);
      } finally {
        await fixture.cleanup();
      }
    });
  });

  test("rejects invalid persisted OpenCode rules with the exact field and a recovery action", async () => {
    await withTempConfig(async (configPath) => {
      const config = createDefaultGlobalConfig();
      config.agentRuntimes.opencode.roleOverrides.qa = {
        rules: [{ permission: "bash", pattern: " ", action: "ask" }],
      };
      await writeFile(configPath, JSON.stringify(config));
      await expect(Effect.runPromise(readSettingsConfigFile(configPath))).rejects.toThrow(
        "agentRuntimes.opencode.roleOverrides.qa.rules.0.pattern",
      );
      await expect(Effect.runPromise(readSettingsConfigFile(configPath))).rejects.toThrow(
        "Fix the values in this file",
      );
    });
  });

  test("discovers runtime paths for a version 2 import without changing its source JSON", async () => {
    await withTempConfig(async (configPath) => {
      const payload = JSON.stringify({
        version: 2,
        agentRuntimes: { opencode: { enabled: false } },
      });
      await writeFile(configPath, payload);
      let calls = 0;
      const initializeConfig: Parameters<typeof loadLegacySettingsConfig>[1] = (legacy) => {
        calls += 1;
        if (!legacy) return Effect.die("Expected version 2 settings");
        return Effect.succeed(
          upgradePersistedGlobalConfigV2(legacy, { opencode: "/tools/opencode" }),
        );
      };
      const config = await Effect.runPromise(
        loadLegacySettingsConfig(configPath, initializeConfig),
      );
      expect(config?.agentRuntimes.opencode).toMatchObject({
        enabled: false,
        executablePath: "/tools/opencode",
      });
      expect(calls).toBe(1);
      expect(await readFile(configPath, "utf8")).toBe(payload);
    });
  });

  test("discovers runtime paths for a new root import without creating config JSON", async () => {
    await withTempConfig(async (configPath) => {
      const initialized = parsePersistedGlobalConfig({ version: 4 });
      initialized.agentRuntimes.opencode.executablePath = "/tools/opencode";
      let calls = 0;
      const initializeConfig: Parameters<typeof loadLegacySettingsConfig>[1] = (legacy) => {
        calls += 1;
        expect(legacy).toBeNull();
        return Effect.succeed(initialized);
      };
      const config = await Effect.runPromise(
        loadLegacySettingsConfig(configPath, initializeConfig),
      );
      expect(config?.agentRuntimes.opencode.executablePath).toBe("/tools/opencode");
      expect(calls).toBe(1);
      await expect(readFile(configPath, "utf8")).rejects.toHaveProperty("code", "ENOENT");
    });
  });

  test("reports an invalid config file with its path, the bad field, and a recovery hint", async () => {
    await withTempConfig(async (configPath) => {
      await writeFile(configPath, JSON.stringify({ version: 3, theme: "blue" }));

      const result = await Effect.runPromise(
        readSettingsConfigFile(configPath).pipe(Effect.result),
      );
      if (result._tag !== "Failure" || !(result.failure instanceof SettingsFileError)) {
        throw new Error("Expected a config validation failure");
      }

      expect(result.failure.message).toBe(
        [
          `Invalid config file ${configPath}:`,
          'theme: Invalid option: expected one of "system"|"light"|"dark"|"midnight" (found "blue")',
          "Fix the values in this file, or move it aside to reset OpenDucktor settings.",
        ].join("\n\n"),
      );
      expect(result.failure).toMatchObject({ reason: "invalid", path: configPath });
    });
  });

  test("reports an unparsable config file with the path and a recovery hint", async () => {
    await withTempConfig(async (configPath) => {
      await writeFile(configPath, "{ not json");

      const result = await Effect.runPromise(
        readSettingsConfigFile(configPath).pipe(Effect.result),
      );
      if (result._tag !== "Failure" || !(result.failure instanceof SettingsFileError)) {
        throw new Error("Expected an invalid settings failure");
      }

      expect(
        result.failure.message.startsWith(`Invalid config file ${configPath}:\n\nInvalid JSON`),
      ).toBe(true);
      expect(
        result.failure.message.endsWith(
          "Fix the values in this file, or move it aside to reset OpenDucktor settings.",
        ),
      ).toBe(true);
    });
  });

  test.each([2, 3, 4] as const)(
    "rejects unknown settings in version %i without changing the file",
    async (version) => {
      await withTempConfig(async (configPath) => {
        const payload = JSON.stringify({ version, theme: "dark", extra: true });
        await writeFile(configPath, payload);

        const result = await Effect.runPromise(
          readSettingsConfigFile(configPath).pipe(Effect.result),
        );

        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toBeInstanceOf(SettingsFileError);
          expect(result.failure.message).toContain("extra:");
          expect(result.failure).toMatchObject({ reason: "invalid", path: configPath });
        }
        expect(await readFile(configPath, "utf8")).toBe(payload);
      });
    },
  );

  test("reports a config value that JSON cannot represent as a validation failure", async () => {
    await withTempConfig(async (configPath) => {
      await writeFile(configPath, '{"version": 3, "theme": 1e400}');

      const result = await Effect.runPromise(
        readSettingsConfigFile(configPath).pipe(Effect.result),
      );
      if (result._tag !== "Failure" || !(result.failure instanceof SettingsFileError)) {
        throw new Error("Expected a config validation failure");
      }

      expect(result.failure.message).toBe(
        [
          `Invalid config file ${configPath}:`,
          "config: Invalid input",
          "Fix the values in this file, or move it aside to reset OpenDucktor settings.",
        ].join("\n\n"),
      );
      expect(result.failure.message).not.toContain('"code"');
    });
  });
});
