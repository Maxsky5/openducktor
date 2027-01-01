import { expect, test } from "bun:test";
import { RUNNER_MODEL_CHOICES_CAPABILITY } from "@openducktor/contracts";
import { Effect } from "effect";
import type { RuntimeQueryReadPort } from "../../ports/runtime-query-read-port";
import { CurrentRunner } from "../../ports/runner-registry-port";
import type { StoredRuntimeProfile } from "../../ports/runtime-profile-store-port";
import { createTestRunnerConnection } from "../../test-support/test-runner";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import {
  createServerGenerationCheck,
  readModelPreferences,
  withServerModelChoices,
} from "./runtime-model-selection";

const entry = (modelId: string) => ({
  id: modelId,
  modelId,
  modelName: modelId,
  providerId: "codex",
  providerName: "Codex",
  variants: [],
});
const off = (...modelIds: string[]) => [{ providerId: "codex", modelIds }];

test.each([
  { runner: "an older runner", capabilities: [], enabled: ["on"] },
  {
    runner: "a runner that reads the server choices",
    capabilities: [RUNNER_MODEL_CHOICES_CAPABILITY],
    enabled: ["on", "server-off"],
  },
])(
  "the server applies its choices to the catalog of $runner",
  async ({ capabilities, enabled }) => {
    const reads: Pick<RuntimeQueryReadPort, "loadRuntimeCatalog"> = {
      // The runner already excluded a model of its own list.
      loadRuntimeCatalog: () =>
        Effect.succeed({
          models: {
            status: "available" as const,
            catalog: {
              models: [entry("on"), entry("server-off")],
              disabledEntries: [entry("runner-off")],
              defaultModelsByProvider: {},
            },
          },
        }),
    };
    const catalog = await Effect.runPromise(
      // SAFETY: the test calls only loadRuntimeCatalog.
      withServerModelChoices(reads as RuntimeQueryReadPort, () => Effect.succeed(off("server-off")))
        .loadRuntimeCatalog({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "repo",
          runtimeKind: "codex",
          workingDirectory: "/repo",
        })
        .pipe(
          Effect.provideService(CurrentRunner, { ...createTestRunnerConnection(), capabilities }),
        ),
    );
    if (catalog.models?.status !== "available") throw new Error("Missing catalog");
    expect(catalog.models.catalog.models.map(({ modelId }) => modelId)).toEqual([...enabled]);
    expect(catalog.models.catalog.disabledEntries?.map(({ modelId }) => modelId)).toContain(
      "runner-off",
    );
  },
);

test("a runner uses its own list only when the server keeps no choices", async () => {
  const profile: StoredRuntimeProfile = {
    id: "codex",
    runtimeKind: "codex",
    name: "Codex",
    enabled: true,
    executablePath: "codex",
    loginFolder: null,
    arguments: [],
    environment: [],
    disabledModels: off("old"),
    createdAt: 1,
    removedAt: null,
    removed: false,
  };
  const read = (choices: ReturnType<typeof off> | null) =>
    Effect.runPromise(
      readModelPreferences(
        { requireProfileForKind: () => Effect.succeed({ profile, profileId: "codex" }) },
        () => Effect.succeed(choices),
      )("codex", "codex"),
    );
  expect((await read(null)).disabledModels).toEqual(off("old"));
  expect((await read([])).disabledModels).toEqual([]);
  expect((await read(off("new"))).disabledModels).toEqual(off("new"));
});

test.each([
  { runner: "an older runner", capabilities: [], rejected: true },
  {
    runner: "a runner that checks the server choices itself",
    capabilities: [RUNNER_MODEL_CHOICES_CAPABILITY],
    rejected: false,
  },
])(
  "the server checks the model of a generation for $runner",
  async ({ capabilities, rejected }) => {
    const check = createServerGenerationCheck({
      readModelPreferences: () => Effect.succeed({ name: "Codex", disabledModels: off("off") }),
      queries: {
        loadRuntimeCatalog: () =>
          Effect.succeed({
            models: {
              status: "available" as const,
              catalog: { models: [], disabledEntries: [entry("off")], defaultModelsByProvider: {} },
            },
          }),
      },
    });
    const result = await Effect.runPromise(
      Effect.result(
        check(
          {
            runnerId: TEST_RUNNER_ID,
            workspaceId: "repo",
            model: { runtimeKind: "codex", providerId: "codex", modelId: "off" },
          },
          Effect.succeed("/repo"),
        ),
      ).pipe(
        Effect.provideService(CurrentRunner, {
          ...createTestRunnerConnection(),
          capabilities: [...capabilities],
        }),
      ),
    );
    expect(result._tag === "Failure").toBe(rejected);
  },
);
