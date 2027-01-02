import { expect, onTestFinished, test } from "bun:test";
import type { AgentRuntimeCatalog, ModelSettings } from "@openducktor/contracts";
import { effectiveRepoConfigFixture } from "../test-support/repo-config-fixture";
import { seedTestRunner, TEST_RUNNER_ID, testRunnersList } from "../test-support/runner-fixture";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { createRepoSettingsConfigFixture } from "../test-support/shared-test-fixtures";
import { modelSettingsQueryOptions, writeModelSettingsToQueries } from "./model-settings";
import {
  type CachedRuntimeCatalog,
  runtimeCatalogQueryKeys,
  runtimeCatalogQueryOptions,
} from "./runtime-catalog";
import { runnerQueryKeys } from "./runner-keys";
import { repoConfigQueryOptions, toRepoSettingsInput, workspaceQueryKeys } from "./workspace";

const model = { runtimeKind: "codex", providerId: "openai", modelId: "gpt" } as const;
const settings: ModelSettings = {
  levels: [
    {
      runnerId: null,
      choices: [{ ...model, enabled: false }],
      defaultModel: model,
      agentDefaults: {},
    },
  ],
};
const catalogRef = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "codex",
  workingDirectory: "/repo",
} as const;
const catalogKey = runtimeCatalogQueryKeys.catalog(catalogRef);
const cached: CachedRuntimeCatalog = {
  models: {
    status: "available",
    catalog: {
      models: [
        {
          id: "gpt",
          modelId: "gpt",
          modelName: "GPT",
          providerId: "openai",
          providerName: "OpenAI",
          variants: [],
        },
      ],
      defaultModelsByProvider: {},
    },
  },
};

const openClient = () => {
  const connection = createTestClientConnection({ client: {} });
  onTestFinished(() => connection.dispose());
  const client = connection.queryClient;
  client.setQueryData(catalogKey, cached);
  return client;
};

test("a change updates the cached catalogs and the repository defaults without a new read", () => {
  const client = openClient();
  seedTestRunner(client);
  const configKey = workspaceQueryKeys.repoConfig("repo", TEST_RUNNER_ID);
  client.setQueryData(configKey, {
    ...createRepoSettingsConfigFixture("repo", "/repo"),
    defaultModel: undefined,
  });

  writeModelSettingsToQueries(client, settings);

  const catalog = client.getQueryData<CachedRuntimeCatalog>(catalogKey);
  expect(catalog?.models).toMatchObject({
    status: "available",
    catalog: { models: [], disabledEntries: [{ modelId: "gpt" }] },
  });
  expect(client.getQueryState(catalogKey)?.isInvalidated).toBe(false);
  const config = client.getQueryData<Parameters<typeof toRepoSettingsInput>[0]>(configKey);
  expect(toRepoSettingsInput(config!).defaultModel).toMatchObject(model);
});

test("a change keeps the age, the invalidation and the error of the cached reads", async () => {
  const client = openClient();
  seedTestRunner(client);
  const configKey = workspaceQueryKeys.repoConfig("repo", TEST_RUNNER_ID);
  client.setQueryData(
    configKey,
    { ...createRepoSettingsConfigFixture("repo", "/repo"), defaultModel: undefined },
    { updatedAt: 1000 },
  );
  for (const queryKey of [configKey, catalogKey]) {
    const read = { queryKey, queryFn: () => Promise.reject(new Error("The host is busy.")) };
    await client.fetchQuery({ ...read, retry: false }).catch(() => {});
    await client.invalidateQueries({ queryKey });
  }
  const stateOf = (queryKey: readonly unknown[]) => {
    const { data: _data, ...state } = client.getQueryState(queryKey)!;
    return state;
  };
  const before = [stateOf(configKey), stateOf(catalogKey)];
  expect(before[0]).toMatchObject({ status: "error", isInvalidated: true, dataUpdatedAt: 1000 });

  writeModelSettingsToQueries(client, settings);

  expect([stateOf(configKey), stateOf(catalogKey)]).toEqual(before);
  const config = client.getQueryData<Parameters<typeof toRepoSettingsInput>[0]>(configKey);
  expect(toRepoSettingsInput(config!).defaultModel).toMatchObject(model);
});

test("the catalog of a runner with its own list loads again", () => {
  const client = openClient();
  const list = testRunnersList();
  list.runners[0]!.capabilities = [];
  client.setQueryData(runnerQueryKeys.list, list);

  writeModelSettingsToQueries(client, settings);

  expect(client.getQueryData<CachedRuntimeCatalog>(catalogKey)).toEqual(cached);
  expect(client.getQueryState(catalogKey)?.isInvalidated).toBe(true);

  // A favorite turns no model on or off, so the runner does not read its models again.
  client.setQueryData(catalogKey, cached);
  writeModelSettingsToQueries(client, {
    levels: [{ ...settings.levels[0]!, choices: [{ ...model, enabled: false, favorite: true }] }],
  });
  expect(client.getQueryState(catalogKey)?.isInvalidated).toBe(false);
});

test("first reads that started before a change show the change", async () => {
  const answers = Promise.withResolvers<void>();
  const late =
    <Value>(value: Value) =>
    async () => {
      await answers.promise;
      return value;
    };
  const config = createRepoSettingsConfigFixture("repo", "/repo");
  const connection = createTestClientConnection({
    client: {
      modelSettingsRead: late({ levels: [] }),
      workspaceGetRepoConfig: late({
        ...effectiveRepoConfigFixture(config),
        defaultModel: undefined,
        inheritedModels: [],
      }),
    },
  });
  onTestFinished(() => connection.dispose());
  const client = connection.queryClient;
  seedTestRunner(client);
  const reads = Promise.all([
    client.fetchQuery(modelSettingsQueryOptions()),
    client.fetchQuery(repoConfigQueryOptions("repo", TEST_RUNNER_ID)),
    client.fetchQuery(
      // SAFETY: the read returns the catalog that the cache keeps.
      runtimeCatalogQueryOptions(catalogRef, late(cached as AgentRuntimeCatalog)),
    ),
  ]);

  writeModelSettingsToQueries(client, settings);
  answers.resolve();

  const [saved, repository, catalog] = await reads;
  expect(saved).toEqual(settings);
  expect(toRepoSettingsInput(repository).defaultModel).toMatchObject(model);
  expect(catalog.models).toMatchObject({
    status: "available",
    catalog: { models: [], disabledEntries: [{ modelId: "gpt" }] },
  });
});
