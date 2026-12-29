import { builtinTaskWorkflows } from "../../../test-support/task-workflows";
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Effect } from "effect";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-service";
import { createTaskStoreTestDouble } from "../../../test-support/task-store-test-double";
import { createSqliteHostDatabaseManager } from "../../../adapters/sqlite/sqlite-task-repository-context";
import { createNodeTaskAssetServices } from "../server/node-task-asset-services";

type TaskAssetState = {
  durableBytes: number[] | null;
  ownerEntries: string[];
  quarantineEntries: string[];
  stagingBytes: number[] | null;
};

export type TestScopeProductionConfigResult = {
  after: TaskAssetState;
  before: TaskAssetState;
  error: string | null;
  taskState: "deleted" | "present";
};

const ownerId = "10000000-0000-4000-8000-000000000001";
const quarantineId = "50000000-0000-4000-8000-000000000001";
const workspaceId = "fixture-workspace";
const taskId = "fixture-task";
const assetId = "550e8400-e29b-41d4-a716-446655440000";

export type TestScopeProductionConfigScenario = "direct" | "symlink";
export const TEST_SCOPE_PRODUCTION_CONFIG_SCENARIOS = ["direct", "symlink"] as const;

export type TestScopeProductionConfigCaseResult = TestScopeProductionConfigResult & {
  configScenario: TestScopeProductionConfigScenario;
};

const runTestScopeProductionConfigCase = async ({
  configScenario,
  homeDir,
}: {
  configScenario: TestScopeProductionConfigScenario;
  homeDir: string;
}): Promise<TestScopeProductionConfigResult> => {
  const configDir = path.join(homeDir, ".openducktor");
  const configuredConfigDir =
    configScenario === "symlink" ? path.join(homeDir, ".openducktor-test-link") : configDir;
  const ownersRoot = path.join(configDir, "task-asset-owners");
  const stagingFile = path.join(
    configDir,
    "task-asset-staging",
    "instances",
    ownerId,
    workspaceId,
    assetId,
  );
  const quarantineRoot = path.join(configDir, "task-asset-quarantine", "instances", ownerId);
  const durableFile = path.join(configDir, "task-assets", workspaceId, taskId, assetId);
  await mkdir(ownersRoot, { recursive: true });
  await mkdir(path.dirname(stagingFile), { recursive: true });
  await mkdir(path.join(quarantineRoot, quarantineId), { recursive: true });
  await mkdir(path.dirname(durableFile), { recursive: true });
  await writeFile(
    path.join(ownersRoot, `${ownerId}.json`),
    JSON.stringify({
      version: 1,
      instanceId: ownerId,
      processId: 999_999,
      startedAtMs: 1,
    }),
  );
  await writeFile(stagingFile, new Uint8Array([1]));
  await writeFile(durableFile, new Uint8Array([2]));
  if (configScenario === "symlink") {
    await symlink(configDir, configuredConfigDir, "dir");
  }

  const readBytes = async (filePath: string): Promise<number[] | null> =>
    readFile(filePath).then(
      (bytes) => [...bytes],
      (cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") {
          return null;
        }
        throw cause;
      },
    );
  const readState = async (): Promise<TaskAssetState> => ({
    durableBytes: await readBytes(durableFile),
    ownerEntries: (await readdir(ownersRoot)).sort(),
    quarantineEntries: (await readdir(quarantineRoot)).sort(),
    stagingBytes: await readBytes(stagingFile),
  });
  const before = await readState();
  let error: string | null = null;
  let taskState: "deleted" | "present" = "present";
  // SAFETY: The config guard throws before the service can read this stub.
  const unusedWorkspaceSettingsService = {} as WorkspaceSettingsService;

  try {
    const services = createNodeTaskAssetServices({
      configDir: { root: configuredConfigDir, scope: "test" },
      contextManager: createSqliteHostDatabaseManager({
        configDir: configuredConfigDir,
        taskWorkflows: builtinTaskWorkflows,
      }),
      resolveTaskStoreAccess: ({ access }) => Effect.succeed(access),
      configuredTaskStore: createTaskStoreTestDouble({
        deleteTask: () =>
          Effect.sync(() => {
            taskState = "deleted";
            return true;
          }),
      }),
      onBackgroundFailure: () => Effect.void,
      workspaceSettingsService: unusedWorkspaceSettingsService,
    });
    await Effect.runPromise(services.startupSweep());
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }

  return { after: await readState(), before, error, taskState };
};

export const runTestScopeProductionConfigCases = async ({
  homeDir,
}: {
  homeDir: string;
}): Promise<TestScopeProductionConfigCaseResult[]> => {
  const results: TestScopeProductionConfigCaseResult[] = [];
  for (const configScenario of TEST_SCOPE_PRODUCTION_CONFIG_SCENARIOS) {
    const result = await runTestScopeProductionConfigCase({ configScenario, homeDir });
    results.push({ configScenario, ...result });
  }
  return results;
};

if (import.meta.main) {
  const homeDir = process.argv[2];
  if (!homeDir || !path.isAbsolute(homeDir)) {
    throw new Error("Expected an absolute test home directory.");
  }
  console.log(JSON.stringify(await runTestScopeProductionConfigCases({ homeDir })));
}
