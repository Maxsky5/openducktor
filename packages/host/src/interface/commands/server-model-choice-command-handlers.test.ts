import { expect, mock, test } from "bun:test";
import type { AgentRuntimeCatalog } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { runOnTestRunner } from "../../test-support/test-runner";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createServerModelChoiceCommandHandlers } from "./server-model-choice-command-handlers";

const entry = (modelId: string) => ({
  id: modelId,
  modelId,
  modelName: modelId,
  providerId: "codex",
  providerName: "Codex",
  variants: [],
});

/** The handlers for an older runner, whose own list turns off `runner-off`. */
const createHandlers = () => {
  const catalog: AgentRuntimeCatalog = {
    models: {
      status: "available",
      catalog: {
        models: [entry("on"), entry("server-off")],
        disabledEntries: [entry("runner-off")],
        defaultModelsByProvider: {},
      },
    },
  };
  const generate = mock(() => Effect.succeed({ text: "done" }));
  const handlers = createServerModelChoiceCommandHandlers(
    {
      agent_runtime_preview_models: () => Effect.succeed(catalog),
      agent_runtime_generate_text: generate,
    },
    {
      readDisabledModels: () => Effect.succeed([{ providerId: "codex", modelIds: ["server-off"] }]),
      checkGeneration: ({ model }, readRepoPath) =>
        readRepoPath.pipe(
          Effect.flatMap(() =>
            model.modelId === "server-off"
              ? Effect.fail(new HostValidationError({ message: "The model is off." }))
              : Effect.void,
          ),
        ),
    },
    () => Effect.succeed("/repo"),
  );
  return { handlers, generate };
};

test("a preview of an older runner also leaves out the models that the server turns off", async () => {
  const { handlers } = createHandlers();
  const { models } = await runOnTestRunner(
    handlers.agent_runtime_preview_models({
      runnerId: TEST_RUNNER_ID,
      input: { runnerId: TEST_RUNNER_ID, repoPath: "/repo", runtimeKind: "codex" },
    }),
  );
  if (models?.status !== "available") throw new Error("Missing catalog");
  expect(models.catalog.models.map(({ modelId }) => modelId)).toEqual(["on"]);
  expect(models.catalog.disabledEntries?.map(({ modelId }) => modelId).sort()).toEqual([
    "runner-off",
    "server-off",
  ]);
});

test("a generation with a model that is off never reaches the runner", async () => {
  const { handlers, generate } = createHandlers();
  const run = (modelId: string) =>
    runOnTestRunner(
      handlers.agent_runtime_generate_text({
        runnerId: TEST_RUNNER_ID,
        input: {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "repo",
          model: { runtimeKind: "codex", providerId: "codex", modelId },
          instructions: "Write a goal.",
          prompt: "The task",
        },
      }),
    );
  await expect(run("server-off")).rejects.toThrow("The model is off.");
  expect(generate).not.toHaveBeenCalled();
  expect(await run("on")).toEqual({ text: "done" });
});
