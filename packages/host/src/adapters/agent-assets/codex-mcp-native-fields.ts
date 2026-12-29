import { nativeFields } from "./native-field-table";

/**
 * The fields of an MCP server entry that Codex 0.173.0 reads, from the codex-rs source at tag
 * `rust-v0.173.0`. The entry is TOML, so a nested field is a dotted key.
 */
export const CODEX_MCP_NATIVE_FIELDS = nativeFields([
  {
    key: "command",
    type: "string",
    description: "Starts a local stdio server with this command.",
    example: 'command = "npx"',
    setBy: "connection",
  },
  {
    key: "args",
    type: "string_list",
    description: "Gives the arguments of the command of a local server.",
    example: 'args = ["-y", "acme-mcp"]',
    setBy: "connection",
  },
  {
    key: "env",
    type: "object",
    description: "Sets environment variables for a local server.",
    example: 'env = { API_KEY = "value" }',
    label: "Environment variables",
    setBy: "connection",
  },
  {
    key: "env_vars",
    type: "string_list",
    description:
      "Names the environment variables that Codex gives a local server. An item can also be a table with name and source.",
    example: 'env_vars = ["API_KEY", { name = "TOKEN", source = "remote" }]',
    label: "Forwarded environment variables",
    transport: "stdio",
  },
  {
    key: "cwd",
    type: "string",
    description: "Sets the working folder of a local server.",
    example: 'cwd = "/path/to/project"',
    label: "Working folder",
    transport: "stdio",
  },
  {
    key: "url",
    type: "string",
    description: "Connects to a remote server at this streamable HTTP URL.",
    example: 'url = "https://mcp.example.com/mcp"',
    setBy: "connection",
  },
  {
    key: "http_headers",
    type: "object",
    description: "Sets static HTTP headers for each request to a remote server.",
    example: 'http_headers = { "X-Team" = "core" }',
    setBy: "connection",
  },
  {
    key: "env_http_headers",
    type: "object",
    description: "Sets HTTP headers from the values of environment variables.",
    example: 'env_http_headers = { "X-Api-Key" = "ACME_API_KEY" }',
    transport: "remote",
  },
  {
    key: "bearer_token_env_var",
    type: "string",
    description: "Names the environment variable that holds the bearer token of a remote server.",
    example: 'bearer_token_env_var = "ACME_TOKEN"',
    transport: "remote",
  },
  {
    key: "http_headers_helper",
    type: "string",
    description:
      "Runs a local command that prints a JSON object of HTTP headers. It works only for a local remote-server connection.",
    example: 'http_headers_helper = "acme-auth headers"',
    transport: "remote",
  },
  {
    key: "environment_id",
    type: "string",
    values: ["local"],
    description: "Sets the execution environment that starts or connects to the server.",
    example: 'environment_id = "my-executor"',
    default: "local",
  },
  {
    key: "auth",
    type: "enum",
    values: ["oauth", "chatgpt", "ema_auth"],
    description: "Sets the sign-in flow of a remote server.",
    example: 'auth = "chatgpt"',
    default: "oauth",
    transport: "remote",
  },
  {
    key: "oauth",
    type: "object",
    description:
      "Holds the OAuth client settings of a remote server. OpenDucktor keeps it as it is.",
    example: 'oauth = { client_id = "my-client" }',
    setBy: "kept",
    transport: "remote",
  },
  {
    key: "oauth_resource",
    type: "string",
    description: "Gives the RFC 8707 resource value that Codex sends at sign-in.",
    example: 'oauth_resource = "https://mcp.example.com"',
    transport: "remote",
  },
  {
    key: "scopes",
    type: "string_list",
    description: "Gives the OAuth scopes that the sign-in asks for.",
    example: 'scopes = ["read", "write"]',
    transport: "remote",
  },
  {
    key: "required",
    type: "boolean",
    description: "On makes `codex exec` fail when the server does not start.",
    example: "required = true",
  },
  {
    key: "startup_readiness",
    type: "enum",
    values: ["connection", "catalog"],
    description: "Starts with a live connection, or accepts a cached tool list.",
    example: 'startup_readiness = "catalog"',
    default: "connection",
  },
  {
    key: "startup_timeout_sec",
    type: "number",
    description: "Sets the seconds that Codex waits for the server to start.",
    example: "startup_timeout_sec = 20",
    label: "Startup timeout",
    default: "10",
    unit: "s",
  },
  {
    key: "startup_timeout_ms",
    type: "number",
    description: "Sets the start time limit. startup_timeout_sec replaces it when you set both.",
    example: "startup_timeout_ms = 20000",
    deprecated: true,
    label: "Startup timeout",
    unit: "ms",
  },
  {
    key: "tool_timeout_sec",
    type: "number",
    description: "Sets the time limit of each tool call of the server.",
    example: "tool_timeout_sec = 120",
    label: "Tool timeout",
    default: "60",
    unit: "s",
  },
  {
    key: "supports_parallel_tool_calls",
    type: "boolean",
    description: "Lets the model call the tools of the server at the same time.",
    example: "supports_parallel_tool_calls = true",
    default: "false",
  },
  {
    key: "tool_input_schema_max_bytes",
    type: "number",
    description:
      "Makes Codex shorten each tool input schema that is larger than this number of bytes.",
    example: "tool_input_schema_max_bytes = 12000",
    default: "5000",
  },
  {
    key: "omit_tools_from",
    type: "string_list",
    values: ["code_mode", "deferred", "direct"],
    description:
      "Names the model surfaces that do not show the tools of the server. An empty list clears the inherited list.",
    example: 'omit_tools_from = ["direct"]',
  },
  {
    key: "default_tools_approval_mode",
    type: "enum",
    values: ["auto", "prompt", "writes", "approve"],
    description:
      "Sets the approval mode of all tools of the server, unless a tool has its own mode.",
    example: 'default_tools_approval_mode = "prompt"',
  },
  {
    key: "enabled_tools",
    type: "string_list",
    description: "Gives the only tools of the server that Codex uses.",
    example: 'enabled_tools = ["search", "read"]',
  },
  {
    key: "disabled_tools",
    type: "string_list",
    description:
      "Gives the tools of the server that Codex does not use. Codex applies it after enabled_tools.",
    example: 'disabled_tools = ["delete"]',
  },
  {
    key: "tools",
    type: "object",
    description: "Sets options for one tool. The key is the tool name.",
    example: 'tools.search.approval_mode = "approve"',
  },
]);
