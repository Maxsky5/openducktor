import { nativeFields } from "./native-field-table";

/**
 * The fields of an MCP server entry that OpenCode 2.4.3 reads, from the `@opencode/schema` 2.4.3
 * package and the docs. They are the fields of a V2 entry.
 */
export const OPENCODE_MCP_NATIVE_FIELDS = nativeFields([
  {
    key: "type",
    type: "enum",
    values: ["local", "remote"],
    description: "Sets the transport. local starts a command and remote connects to a URL.",
    example: '"type": "local"',
    setBy: "connection",
  },
  {
    key: "command",
    type: "string_list",
    description: "Gives the command and its arguments for a local server.",
    example: '"command": ["npx", "-y", "@modelcontextprotocol/server-everything"]',
    setBy: "connection",
  },
  {
    key: "environment",
    type: "object",
    description: "Adds environment variables to a local server.",
    example: '"environment": { "API_KEY": "{env:API_KEY}" }',
    setBy: "connection",
  },
  {
    key: "url",
    type: "string",
    description: "Gives the Streamable HTTP endpoint of a remote server.",
    example: '"url": "https://mcp.example.com/mcp"',
    setBy: "connection",
  },
  {
    key: "headers",
    type: "object",
    description: "Adds HTTP headers to the requests to a remote server.",
    example: '"headers": { "Authorization": "Bearer {env:TOKEN}" }',
    setBy: "connection",
  },
  {
    key: "cwd",
    type: "string",
    description:
      "Sets the folder that a local server runs in. A relative path starts at the workspace.",
    example: '"cwd": "./tools"',
    label: "Working folder",
    transport: "stdio",
  },
  {
    key: "disabled",
    type: "boolean",
    description: "true stops OpenCode from connecting to the server.",
    example: '"disabled": true',
    setBy: "switch",
  },
  {
    key: "codemode",
    type: "boolean",
    description: "false gives the tools of the server directly, not through Code Mode.",
    example: '"codemode": false',
    default: "true",
  },
  {
    key: "timeout.startup",
    type: "number",
    description: "Sets the time limit to start the server.",
    example: '"timeout": { "startup": 60000 }',
    default: "30000",
    unit: "ms",
  },
  {
    key: "timeout.catalog",
    type: "number",
    description: "Sets the time limit to list the tools, prompts, and resources.",
    example: '"timeout": { "catalog": 30000 }',
    default: "30000",
    unit: "ms",
  },
  {
    key: "timeout.execution",
    type: "number",
    description: "Sets the time limit of each tool call.",
    example: '"timeout": { "execution": 120000 }',
    default: "43200000",
    unit: "ms",
  },
  {
    key: "protocol",
    type: "enum",
    values: ["auto", "legacy", "2026-07-28"],
    description: "Picks the MCP protocol. auto tries 2026-07-28 and then legacy.",
    example: '"protocol": "legacy"',
    default: "auto",
  },
  {
    key: "pool",
    type: "boolean",
    description:
      "Shares one connection between folders with the same settings. Only 2026-07-28 connections share.",
    example: '"pool": true',
    default: "false",
  },
  {
    key: "oauth",
    type: "object",
    description:
      "false stops OAuth for a remote server. An object sets the OAuth client. OpenDucktor keeps it as it is.",
    example: '"oauth": { "client_id": "my-client" }',
    setBy: "kept",
    transport: "remote",
  },
]);
