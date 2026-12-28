import type { AgentAssetNativeFields } from "@openducktor/contracts";
import { ANTIGRAVITY_MCP_NATIVE_FIELDS } from "./antigravity-mcp-native-fields";
import { nativeFields } from "./native-field-table";

/**
 * The native fields that Antigravity 1.5.22 (`agy`) reads, from the Antigravity docs and the
 * binary. A field with `setBy` is one that OpenDucktor writes in another place. Every other field
 * is an option of the editor.
 */
export const ANTIGRAVITY_NATIVE_FIELDS: AgentAssetNativeFields = {
  skill: nativeFields([
    {
      key: "name",
      type: "string",
      description: "Gives the name of the skill.",
      example: "name: code-review",
      default: "the folder name",
      setBy: "name",
    },
    {
      key: "description",
      type: "string",
      description: "Tells the agent what the skill does and when to use it.",
      example: "description: Reviews code changes for bugs.",
      setBy: "description",
    },
    {
      key: "disable-model-invocation",
      type: "boolean",
      description:
        "true stops the agent from starting the skill. Only a user can start it with /name.",
      example: "disable-model-invocation: true",
      setBy: "invocation",
    },
    {
      key: "disable-slash-command",
      type: "boolean",
      description: "true removes the skill from the / menu. The agent can still use the skill.",
      example: "disable-slash-command: true",
      setBy: "invocation",
    },
    {
      key: "metadata.icon",
      type: "string",
      description: "Sets the icon of the skill in the skill list, as an emoji or an icon name.",
      example: 'metadata:\n  icon: "🚀"',
    },
    {
      key: "metadata.logo",
      type: "string",
      description: "Gives the path of the logo file of the skill, relative to the skill folder.",
      example: "metadata:\n  logo: logo.svg",
    },
    {
      key: "metadata.publisher",
      type: "string",
      description: "Gives the name of the publisher of the skill.",
      example: "metadata:\n  publisher: Acme",
    },
    {
      key: "metadata.version",
      type: "string",
      description: "Gives the version of the skill.",
      example: 'metadata:\n  version: "1.2.0"',
    },
  ]),
  subagent: nativeFields([
    {
      key: "name",
      type: "string",
      description: "Gives the unique name of the agent.",
      example: "name: code-auditor",
      setBy: "name",
    },
    {
      key: "description",
      type: "string",
      description: "Tells the parent agent when to give work to this agent.",
      example: "description: Audits code for security issues.",
      setBy: "description",
    },
    {
      key: "model",
      type: "enum",
      values: ["inherit", "flash", "flash_lite", "pro"],
      description: "Sets the model tier when the agent runs as a subagent.",
      example: "model: flash",
      default: "inherit",
      setBy: "model",
    },
    {
      key: "tools",
      type: "string_list",
      description: "Gives the built-in tools that the agent can use. send_message is always on.",
      example: "tools:\n  - read_file\n  - run_command",
    },
    {
      key: "mainAgent",
      type: "boolean",
      description: "true lets users pick the agent as the main agent of a session.",
      example: "mainAgent: false",
      default: "true",
    },
    {
      key: "subagent",
      type: "boolean",
      description: "true lets the main agent start this agent with invoke_subagent.",
      example: "subagent: true",
      default: "true",
    },
    {
      key: "hidden",
      type: "boolean",
      description: "true removes the agent from the agent lists.",
      example: "hidden: true",
    },
    {
      key: "disabled",
      type: "boolean",
      description: "true turns the agent off.",
      example: "disabled: true",
    },
    {
      key: "commandExecutionPolicy",
      type: "enum",
      values: ["off", "auto", "eager", "sandbox"],
      description: "Sets how the agent runs shell commands.",
      example: "commandExecutionPolicy: sandbox",
      default: "sandbox",
    },
    {
      key: "inheritMcp",
      type: "boolean",
      description: "true gives the agent the workspace and user MCP servers.",
      example: "inheritMcp: false",
      default: "true",
    },
    {
      key: "inheritCustomizations",
      type: "boolean",
      description: "true gives the agent your skills, rules, plugins, subagents, and MCP servers.",
      example: "inheritCustomizations: false",
      default: "true",
    },
    {
      key: "inheritScopes",
      type: "enum",
      values: ["all", "none", "repo_and_org"],
      description:
        "Picks the customization scopes that the agent inherits. Do not set it with inheritCustomizations.",
      example: "inheritScopes: repo_and_org",
    },
    {
      key: "excludeDefaultComponents",
      type: "boolean",
      description: "true removes the default prompt sections and built-in tools.",
      example: "excludeDefaultComponents: true",
    },
    {
      key: "skills",
      type: "string_list",
      description: "Gives the paths of the skills that the agent loads.",
      example: "skills:\n  - skills/security-checklist",
    },
    {
      key: "preloadSkills",
      type: "string_list",
      description: "Gives the skills whose full text the agent gets at the start.",
      example: "preloadSkills:\n  - security-checklist",
    },
    {
      key: "agents",
      type: "string_list",
      description: "Gives the agent files that this agent can start as subagents.",
      example: "agents:\n  - child.md",
    },
    {
      key: "rules",
      type: "string_list",
      description: "Gives the rule files that always apply to the agent.",
      example: "rules:\n  - rules/style.md",
    },
    {
      key: "plugins",
      type: "string_list",
      description: "Gives the plugins that the agent loads.",
      example: "plugins:\n  - my-plugin",
    },
    {
      key: "hooks",
      type: "string_list",
      description: "Gives the paths of the hook files that the agent loads.",
      example: "hooks:\n  - hooks/review.json",
    },
    {
      key: "mcpServers",
      type: "object",
      description:
        "Gives a list of MCP servers for the agent. Each item has a name and the fields of an mcp_config.json server.",
      example: "mcpServers:\n  - name: docs\n    url: https://mcp.example.com/mcp",
    },
  ]),
  mcp_server: ANTIGRAVITY_MCP_NATIVE_FIELDS,
};
