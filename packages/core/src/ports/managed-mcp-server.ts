/** The variables of one managed OpenDucktor MCP server. The host reads them from its headers. */
export type ManagedMcpServerEnvironment = {
  readonly ODT_HOST_URL: string;
  readonly ODT_HOST_TOKEN: string;
} & Readonly<Record<string, string>>;

/** The managed OpenDucktor MCP server for one workspace. */
export type ManagedMcpServer = {
  readonly environment: ManagedMcpServerEnvironment;
};

/** Resolves the managed MCP server for one workspace. */
export type ManagedMcpServerResolver = (workspaceId: string) => Promise<ManagedMcpServer>;
