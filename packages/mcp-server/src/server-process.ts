import type { OdtHostBridgeClientDeps } from "./host-bridge-client";

/** What a server uses from its process. The host gives its own values for a server that it runs. */
export type McpServerProcess = OdtHostBridgeClientDeps & {
  readonly env: Readonly<Record<string, string | undefined>>;
};

export const currentServerProcess = (): McpServerProcess => ({ env: process.env });
