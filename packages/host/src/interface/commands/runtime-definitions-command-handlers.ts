import { Effect } from "effect";
import type { RuntimeDefinitionsService } from "../../application/runtimes/runtime-definitions-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { requireNoArgs } from "./command-inputs";

export const createRuntimeDefinitionsCommandHandlers = (
  runtimeDefinitionsService: RuntimeDefinitionsService,
) =>
  ({
    runtime_definitions_list: (args) => {
      requireNoArgs("runtime_definitions_list", args);
      return Effect.succeed(runtimeDefinitionsService.listRuntimeDefinitions());
    },
  }) satisfies HostCommandHandlerDefinitions;
