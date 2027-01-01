import { RUNNER_COMMAND_INPUT_SCHEMAS, type RunnerWorkspaceRef } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  type ServerModelChoices,
  withServerCatalogChoices,
} from "../../application/runtimes/runtime-model-selection";
import type { HostError } from "../../effect/host-errors";
import type { HostCommandArgs, HostCommandResult } from "../router/host-command-router";
import { decodeCommandInput } from "./command-inputs";

type Relay<Name extends "agent_runtime_preview_models" | "agent_runtime_generate_text"> = (
  args: HostCommandArgs,
) => Effect.Effect<HostCommandResult<Name>, HostError>;

/**
 * The relayed commands that use a model. An older runner checks only its own list, so the server
 * applies its choices before a generation and to the result of a preview.
 */
export const createServerModelChoiceCommandHandlers = (
  relay: {
    agent_runtime_preview_models: Relay<"agent_runtime_preview_models">;
    agent_runtime_generate_text: Relay<"agent_runtime_generate_text">;
  },
  { readDisabledModels, checkGeneration }: ServerModelChoices,
  readRepoPath: (scope: RunnerWorkspaceRef) => Effect.Effect<string, HostError>,
) => ({
  agent_runtime_preview_models: (args: HostCommandArgs) =>
    Effect.gen(function* () {
      const command = "agent_runtime_preview_models";
      const { input } = yield* decodeCommandInput(
        RUNNER_COMMAND_INPUT_SCHEMAS[command],
        args,
        command,
      );
      const catalog = yield* relay[command](args);
      return yield* withServerCatalogChoices(catalog, input.runtimeKind, readDisabledModels);
    }),
  agent_runtime_generate_text: (args: HostCommandArgs) =>
    Effect.gen(function* () {
      const command = "agent_runtime_generate_text";
      const { input } = yield* decodeCommandInput(
        RUNNER_COMMAND_INPUT_SCHEMAS[command],
        args,
        command,
      );
      yield* checkGeneration(input, readRepoPath(input));
      return yield* relay[command](args);
    }),
});
