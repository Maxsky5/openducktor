import { nativeFields } from "./native-field-table";

/**
 * The fields of an MCP server entry that Antigravity 1.5.22 (`agy`) reads, from the Antigravity
 * docs and the binary.
 */
export const ANTIGRAVITY_MCP_NATIVE_FIELDS = nativeFields([
  {
    key: "command",
    type: "string",
    description: "Gives the program that starts a local stdio server.",
    example: '"command": "npx"',
    setBy: "connection",
  },
  {
    key: "args",
    type: "string_list",
    description: "Gives the arguments of the command.",
    example: '"args": ["-y", "my-mcp"]',
    setBy: "connection",
  },
  {
    key: "env",
    type: "object",
    description: "Gives the environment variables of the server process.",
    example: '"env": { "API_KEY": "abc" }',
    label: "Environment variables",
    setBy: "connection",
  },
  {
    key: "url",
    type: "string",
    description: "Gives the Streamable HTTP endpoint of a remote server.",
    example: '"url": "https://api.example.com/mcp"',
    setBy: "connection",
  },
  {
    key: "serverUrl",
    type: "string",
    description: "Gives the Streamable HTTP endpoint of a remote server. It is the same as url.",
    example: '"serverUrl": "https://api.example.com/mcp"',
    setBy: "connection",
  },
  {
    key: "headers",
    type: "object",
    description: "Gives the HTTP headers that Antigravity sends to a remote server.",
    example: '"headers": { "Authorization": "Bearer abc" }',
    setBy: "connection",
  },
  {
    key: "cwd",
    type: "string",
    description: "Sets the working folder of a local server.",
    example: '"cwd": "/Users/me/tools/sqlite-mcp"',
    label: "Working folder",
    transport: "stdio",
  },
  {
    key: "disabled",
    type: "boolean",
    description: "true turns the server off and keeps its settings.",
    example: '"disabled": true',
    setBy: "switch",
  },
  {
    key: "timeoutSeconds",
    type: "number",
    description:
      "Sets the time limit to connect and of each tool call. A negative value removes the limits.",
    example: '"timeoutSeconds": 600',
    label: "Timeout",
    unit: "s",
  },
  {
    key: "enabledTools",
    type: "string_list",
    description: "Gives the only tools of the server that the agent can see.",
    example: '"enabledTools": ["query", "list_tables"]',
  },
  {
    key: "disabledTools",
    type: "string_list",
    description: "Gives the tools of the server that the agent cannot see.",
    example: '"disabledTools": ["drop_table"]',
  },
  {
    key: "tools",
    type: "object",
    description: "Gives settings for each tool, by tool name.",
    example: '"tools": { "query": { "eager": true } }',
  },
  {
    key: "authProviderType",
    type: "enum",
    values: ["google_credentials"],
    description: "Signs the requests with Google Application Default Credentials.",
    example: '"authProviderType": "google_credentials"',
    transport: "remote",
  },
  {
    key: "oauth",
    type: "object",
    description:
      "Holds the OAuth client ID and secret of a remote server. OpenDucktor keeps it as it is.",
    example: '"oauth": { "clientId": "my-client" }',
    setBy: "kept",
    transport: "remote",
  },
  {
    key: "variables",
    type: "object",
    description:
      "Gives a list of values that the user must enter before the server starts. Use them as ${NAME}.",
    example: '"variables": [{ "name": "API_TOKEN" }]',
  },
]);
