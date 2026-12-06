import type { RuntimeSessionScope, OpenCodeCreationSettings } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { SettingsConfigError } from "./settings-config-port";

export type OpenCodeCreationSettingsPort = {
  resolve(scope: RuntimeSessionScope): Effect.Effect<OpenCodeCreationSettings, SettingsConfigError>;
};
