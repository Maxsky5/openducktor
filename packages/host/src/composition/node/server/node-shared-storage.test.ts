import { checkStartupSettingsEffect } from "../check-startup-settings";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";

import {
  createLegacyTaskStore,
  toLegacyGlobalConfig,
} from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { createDefaultGlobalConfig } from "../../../config/global-config";
import { SettingsFileError } from "../../../effect/host-errors";
import { createUserEnvironment } from "../../../infrastructure/process/user-environment";
import type { ToolDiscoveryPort } from "../../../ports/tool-discovery-port";
import { builtinTaskWorkflows } from "../../../test-support/task-workflows";
import { createNodeSharedStorage, loadConfigToImport } from "./node-shared-storage";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const noToolDiscovery = Effect.die("Current settings need no tool discovery.");
const userPath = { environment: { PATH: "/usr/bin" }, error: null };
const toolDiscovery: ToolDiscoveryPort = {
  discoverTool: () => noToolDiscovery,
  resolveToolPath: () => noToolDiscovery,
  validateToolPath: () => noToolDiscovery,
};

const makePorts = async () => {
  const configRoot = await mkdtemp(path.join(tmpdir(), "odt-shared-storage-"));
  directories.push(configRoot);
  return {
    configDir: { root: configRoot, scope: "test" as const },
    toolDiscovery,
    userEnvironment: createUserEnvironment(userPath, Effect.succeed(userPath)),
  };
};

const startStorage = async (ports: Awaited<ReturnType<typeof makePorts>>) => {
  const phases: string[] = [];
  const storage = await Effect.runPromise(
    createNodeSharedStorage(ports, builtinTaskWorkflows, (phase) =>
      Effect.sync(() => void phases.push(phase)),
    ),
  );
  await Effect.runPromise(storage.taskDatabase.dispose());
  return phases;
};

test("imports settings without the worker when no legacy task store exists", async () => {
  const ports = await makePorts();
  const configPath = path.join(ports.configDir.root, "config.json");
  await writeFile(configPath, JSON.stringify(createDefaultGlobalConfig()));

  expect(await startStorage(ports)).toEqual([]);
  expect(JSON.parse(await readFile(configPath, "utf8"))).toMatchObject({ version: 5 });
});

test("reports the worker import when a legacy task store exists", async () => {
  const ports = await makePorts();
  const config = createDefaultGlobalConfig();
  config.workspaces.alpha = repoConfigFixture({
    workspaceId: "alpha",
    workspaceName: "Alpha",
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repos/alpha" } }],
  });
  await writeFile(
    path.join(ports.configDir.root, "config.json"),
    JSON.stringify(toLegacyGlobalConfig(config)),
  );
  await createLegacyTaskStore(
    path.join(ports.configDir.root, "task-stores", "alpha", "database.sqlite"),
    11,
  );

  expect(await startStorage(ports)).toEqual(["started", "finished"]);
});

describe("loadConfigToImport", () => {
  const preferencesOnly = new SettingsFileError({
    reason: "databaseMissing",
    path: "/config.json",
    message: "preferences only",
  });

  test("returns null when another host finished the import", async () => {
    expect(
      await Effect.runPromise(
        loadConfigToImport(Effect.fail(preferencesOnly), Effect.succeed(false)),
      ),
    ).toBeNull();
  });

  test("keeps the error when the import is still pending", async () => {
    expect(
      await Effect.runPromise(
        Effect.flip(loadConfigToImport(Effect.fail(preferencesOnly), Effect.succeed(true))),
      ),
    ).toBe(preferencesOnly);
  });
});

test("moves the stars of every runner and profile from the settings file to the shared list", async () => {
  const ports = await makePorts();
  const root = ports.configDir.root;
  const configPath = path.join(root, "config.json");
  const model = { runtimeKind: "codex", providerId: "codex", modelId: "retired" } as const;
  const stars = [
    { ...model, runtimeProfileId: "codex:old" },
    { ...model, runnerId: crypto.randomUUID() },
  ];
  for (const payload of [
    { ...createDefaultGlobalConfig(), agentModelFavorites: stars },
    { version: 5, agentModelFavorites: [...stars, { ...model, modelId: "second" }] },
  ]) {
    await writeFile(configPath, JSON.stringify(payload));
    await Effect.runPromise(checkStartupSettingsEffect("test", { OPENDUCKTOR_CONFIG_DIR: root }));
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual(payload);
    const opened = await Effect.runPromise(
      createNodeSharedStorage(ports, builtinTaskWorkflows, undefined, true),
    );
    try {
      expect(JSON.parse(await readFile(configPath, "utf8"))).not.toHaveProperty(
        "agentModelFavorites",
      );
      const { levels } = await Effect.runPromise(opened.modelSettingsStore.read());
      expect(levels.map(({ runnerId, choices }) => [runnerId, choices])).toEqual([
        [
          null,
          payload.version === 5
            ? [
                { ...model, favorite: true },
                { ...model, modelId: "second", favorite: true },
              ]
            : [{ ...model, favorite: true }],
        ],
      ]);
    } finally {
      await Effect.runPromise(opened.taskDatabase.dispose());
    }
  }
});
