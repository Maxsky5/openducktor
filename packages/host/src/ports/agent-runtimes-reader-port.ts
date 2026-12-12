import { Effect } from "effect";
import type {
  ServerAgentRuntimes,
  SettingsConfigError,
  SettingsConfigPort,
} from "./settings-config-port";

/** Reads the saved policies of the agent runtimes, which the server keeps. */
export type AgentRuntimesReaderPort = {
  readAgentRuntimes(): Effect.Effect<ServerAgentRuntimes, SettingsConfigError>;
};

/** The agent runtime policies of a settings config. */
export const agentRuntimesReaderOf = (
  settings: Pick<SettingsConfigPort, "readGlobalConfig">,
): AgentRuntimesReaderPort => ({
  readAgentRuntimes: () =>
    settings.readGlobalConfig().pipe(Effect.map((config) => config.agentRuntimes)),
});
