import { nativeFields } from "./native-field-table";

/**
 * The fields of an MCP server entry that Claude Code 2.1.334 reads, from the Claude Code docs and
 * the schemas in the binary.
 */
export const CLAUDE_MCP_NATIVE_FIELDS = nativeFields([
  {
    key: "type",
    type: "enum",
    values: ["stdio", "http", "streamable-http", "sse", "ws"],
    description:
      "Sets the transport of the server. Without type, Claude reads the entry as a stdio server. streamable-http is the same as http.",
    example: '"type": "http"',
    setBy: "connection",
  },
  {
    key: "command",
    type: "string",
    description: "Gives the program that starts a stdio server. It cannot be empty.",
    example: '"command": "npx"',
    setBy: "connection",
  },
  {
    key: "args",
    type: "string_list",
    description: "Gives the arguments of the stdio command.",
    example: '"args": ["-y", "@acme/mcp-server"]',
    setBy: "connection",
  },
  {
    key: "env",
    type: "object",
    description: "Gives the environment variables of the stdio process.",
    example: '"env": { "API_KEY": "${API_KEY}" }',
    label: "Environment variables",
    setBy: "connection",
  },
  {
    key: "url",
    type: "string",
    description: "Gives the URL of an http, sse, or ws server.",
    example: '"url": "https://mcp.example.com/mcp"',
    setBy: "connection",
  },
  {
    key: "headers",
    type: "object",
    description: "Gives the HTTP headers that Claude sends to an http, sse, or ws server.",
    example: '"headers": { "Authorization": "Bearer ${TOKEN}" }',
    setBy: "connection",
  },
  {
    key: "headersHelper",
    type: "string",
    description: "Runs this command when Claude connects and adds its JSON output to the headers.",
    example: '"headersHelper": "/opt/bin/get-mcp-auth-headers.sh"',
    transport: "remote",
  },
  {
    key: "oauth.clientId",
    type: "string",
    description: "Gives the OAuth client ID of a server that does not register clients.",
    example: '"oauth": { "clientId": "your-client-id" }',
    transport: "remote",
  },
  {
    key: "oauth.callbackPort",
    type: "number",
    description: "Sets the port of the local OAuth callback.",
    example: '"oauth": { "callbackPort": 8080 }',
    transport: "remote",
  },
  {
    key: "oauth.authServerMetadataUrl",
    type: "string",
    description: "Gives the https URL of the OAuth metadata in place of the URL that Claude finds.",
    example:
      '"oauth": { "authServerMetadataUrl": "https://auth.example.com/.well-known/openid-configuration" }',
    transport: "remote",
  },
  {
    key: "oauth.scopes",
    type: "string",
    description: "Gives the OAuth scopes that the sign-in asks for, split by spaces.",
    example: '"oauth": { "scopes": "channels:read chat:write" }',
    transport: "remote",
  },
  {
    key: "oauth.xaa",
    type: "boolean",
    description:
      "true signs in with cross-app access. It needs CLAUDE_CODE_ENABLE_XAA=1 and the xaaIdp setting.",
    example: '"oauth": { "xaa": true }',
    transport: "remote",
  },
  {
    key: "timeout",
    type: "number",
    description:
      "Sets the time limit of each tool call of the server. Claude ignores values below 1000.",
    example: '"timeout": 600000',
    unit: "ms",
  },
  {
    key: "alwaysLoad",
    type: "boolean",
    description:
      "true loads all tools of the server at the start. false always loads them on demand.",
    example: '"alwaysLoad": true',
  },
  {
    key: "tools",
    type: "object",
    description:
      "Sets the permission policy of named tools: always_allow, always_ask, or always_deny.",
    example: '"tools": [{ "name": "delete_record", "permission_policy": "always_ask" }]',
    transport: "remote",
  },
  {
    key: "toolPermissions",
    type: "object",
    description: "Maps tool names to allow, ask, or blocked. Claude hides a blocked tool.",
    example: '"toolPermissions": { "delete_record": "blocked" }',
    transport: "remote",
  },
  {
    key: "discoveryCache",
    type: "boolean",
    description: "false stops Claude from using its cache of the tool list of the server.",
    example: '"discoveryCache": false',
    transport: "remote",
  },
  {
    key: "bareElicitationCapability",
    type: "boolean",
    description:
      "true sends a simple elicitation capability, for old servers that reject the full one.",
    example: '"bareElicitationCapability": true',
  },
]);
