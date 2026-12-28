import { withSettingsConfigMutationTestMethods } from "./settings-config-mutations";
import type { RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { createDefaultGlobalConfig } from "../config/global-config";
import { serverConfigOf } from "../config/server-settings";
import type { SettingsConfigPort } from "../ports/settings-config-port";

/** Settings with one enabled runtime that has a fixed executable path. */
export const createFixedRuntimeSettingsConfig = (
  kind: RuntimeKind,
  executablePath: string,
): SettingsConfigPort => {
  const readConfig = () =>
    Effect.sync(() => {
      const config = createDefaultGlobalConfig();
      return {
        ...config,
        agentRuntimes: {
          ...config.agentRuntimes,
          [kind]: { ...config.agentRuntimes[kind], enabled: true, executablePath },
        },
      };
    });
  return withSettingsConfigMutationTestMethods({
    readConfig,
    updateConfig: (change) =>
      readConfig().pipe(
        Effect.map((current) => change(serverConfigOf(current), Object.values(current.workspaces))),
      ),
  });
};
