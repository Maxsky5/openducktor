import { Effect } from "effect";
import type { ModelSettingsService } from "../application/models/model-settings-service";
import type { ReadServerModelChoices } from "../application/runtimes/runtime-model-selection";

/** Model settings without a saved level. */
export const noModelSettings: Pick<
  ModelSettingsService,
  "readInheritedDefaults" | "readFavorites"
> = {
  readInheritedDefaults: () => Effect.succeed([]),
  readFavorites: () => Effect.succeed([]),
};

/** The choices of an older server, which keeps none. */
export const noServerModelChoices: ReadServerModelChoices = () => Effect.succeed(null);
