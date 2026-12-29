import type { OdtHostBridgeClientDeps } from "./host-bridge-client";

/** What a server uses from its process. The host gives its own values for a server that it runs. */
export type McpServerProcess = OdtHostBridgeClientDeps & {
  readonly env: Readonly<Record<string, string | undefined>>;
  /**
   * Skips the checks of the host and of the workspace. The host sets it for a request after the
   * connection: the client made the checks when it connected, and the host checks each call again.
   */
  readonly skipsHostChecks?: boolean;
};

export const currentServerProcess = (): McpServerProcess => ({ env: process.env });
