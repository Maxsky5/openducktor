import {
  agentModelFavoriteEditSchema,
  modelSettingsUpdateInputSchema,
} from "@openducktor/contracts";
import { z } from "zod";
import type { ReadRepositoryModels } from "../../application/models/repository-model-reads";
import type { ModelSettingsService } from "../../application/models/model-settings-service";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { parseCommandInput, requireNoArgs } from "./command-inputs";

export const createModelSettingsCommandHandlers = (
  service: Pick<ModelSettingsService, "read" | "update" | "updateFavorite">,
  readRepositoryModels: ReadRepositoryModels,
) =>
  ({
    model_settings_read: (args) => {
      requireNoArgs("model_settings_read", args);
      return service.read();
    },
    model_settings_update: (args) =>
      service.update(
        parseCommandInput(modelSettingsUpdateInputSchema, args, "model_settings_update"),
        readRepositoryModels,
      ),
    workspace_update_agent_model_favorites: (args) =>
      service.updateFavorite(
        parseCommandInput(
          z.strictObject({ change: agentModelFavoriteEditSchema }),
          args,
          "workspace_update_agent_model_favorites",
        ).change,
      ),
  }) satisfies HostCommandHandlerDefinitions;
