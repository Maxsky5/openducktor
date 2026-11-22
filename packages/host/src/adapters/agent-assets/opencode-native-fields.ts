import type { AgentAssetNativeFields } from "@openducktor/contracts";
import { OPENCODE_MCP_NATIVE_FIELDS } from "./opencode-mcp-native-fields";

/**
 * The native fields that OpenCode 2.4.3, from the `@opencode/schema` 2.4.3 package and the docs. MCP fields are those of a V2 entry. A field with `setBy` is one that OpenDucktor writes in
 * another place. Every other field is an option of the editor.
 */
export const OPENCODE_NATIVE_FIELDS: AgentAssetNativeFields = {
  skill: [
    {
      key: "name",
      type: "string",
      values: [],
      description: "Sets the display name. The folder name stays the skill ID.",
      example: "name: Release notes",
      deprecated: false,
      setBy: "name",
    },
    {
      key: "description",
      type: "string",
      values: [],
      description:
        "Tells the model when to use the skill. OpenCode does not show a skill without a description to the model.",
      example: "description: Writes release notes from merged pull requests",
      deprecated: false,
      setBy: "description",
    },
    {
      key: "disable-model-invocation",
      type: "boolean",
      values: [],
      description:
        "true removes the skill from the list that the model sees. A user can still load it by its ID.",
      example: "disable-model-invocation: true",
      deprecated: false,
      setBy: "invocation",
    },
    {
      key: "metadata",
      type: "object",
      values: [],
      description:
        "Holds free key-value data about the skill. OpenCode reads only opencode/autoinvoke from it.",
      example: "metadata:\n  author: team-a",
      deprecated: false,
    },
    {
      key: "metadata.opencode/autoinvoke",
      type: "boolean",
      values: [],
      description:
        "false removes the skill from the list that the model sees. This value wins over disable-model-invocation.",
      example: "metadata:\n  opencode/autoinvoke: false",
      deprecated: false,
      setBy: "invocation",
    },
  ],
  subagent: [
    {
      key: "name",
      type: "string",
      values: [],
      description:
        "Sets the agent ID in a Markdown file. If you do not set it, OpenCode uses the file path.",
      example: "name: reviewer",
      deprecated: false,
      setBy: "name",
    },
    {
      key: "description",
      type: "string",
      values: [],
      description: "Tells the model when to use the agent.",
      example: "description: Reviews database migrations for safety",
      deprecated: false,
      setBy: "description",
    },
    {
      key: "system",
      type: "string",
      values: [],
      description:
        "Replaces the base system prompt. In a Markdown file, the body is the prompt and a system field has no effect.",
      example: '"system": "Review only. Do not change files."',
      deprecated: false,
      setBy: "instructions",
    },
    {
      key: "model",
      type: "string",
      values: [],
      description:
        "Sets the model as provider/model. A #variant suffix picks the reasoning variant.",
      example: "model: anthropic/claude-sonnet-5-5#high",
      deprecated: false,
      setBy: "model",
    },
    {
      key: "variant",
      type: "string",
      values: [],
      description:
        "The old place of the variant in a Markdown file. OpenCode adds it to model as #variant. Use model in a current file.",
      example: "variant: high",
      deprecated: true,
      setBy: "model",
    },
    {
      key: "mode",
      type: "enum",
      values: ["subagent", "primary", "all"],
      description:
        "Says where the agent shows: subagent for the task tool, primary for the user, all for both.",
      example: "mode: subagent",
      deprecated: false,
      default: "primary",
      newFileValue: "subagent",
    },
    {
      key: "hidden",
      type: "boolean",
      values: [],
      description:
        "Hides the agent from the subagent list of the model and from the agent picker. It is not a security control.",
      example: "hidden: true",
      deprecated: false,
    },
    {
      key: "color",
      type: "string",
      values: [],
      description:
        "Sets the color of the agent as a six-digit hex code. OpenCode ignores a color in a different format.",
      example: 'color: "#ff6b6b"',
      deprecated: false,
    },
    {
      key: "steps",
      type: "number",
      values: [],
      description:
        "Limits the model steps. At the limit, OpenCode asks the model for a text answer without tools.",
      example: "steps: 8",
      deprecated: false,
    },
    {
      key: "disabled",
      type: "boolean",
      values: [],
      description: "true removes the agent.",
      example: "disabled: true",
      deprecated: false,
      setBy: "switch",
    },
    {
      key: "permissions",
      type: "object",
      values: [],
      description:
        "Gives an ordered list of tool rules with action, resource, and effect (allow, ask, or deny). The last rule that matches wins.",
      example: 'permissions:\n  - { action: edit, resource: "*", effect: deny }',
      deprecated: false,
    },
    {
      key: "tools",
      type: "object",
      values: [],
      description:
        "Turns tools on or off by name in a V1 file. OpenCode changes it to permission rules. Use permissions.",
      example: "tools:\n  write: false",
      deprecated: true,
    },
    {
      key: "permission",
      type: "object",
      values: [],
      description:
        "Sets ask, allow, or deny for each tool in a V1 file. OpenCode changes it to permissions.",
      example: "permission:\n  edit: deny",
      deprecated: true,
    },
    {
      key: "maxSteps",
      type: "number",
      values: [],
      description: "The old name of steps in a V1 file.",
      example: "maxSteps: 8",
      deprecated: true,
    },
    {
      key: "disable",
      type: "boolean",
      values: [],
      description: "The old name of disabled in a V1 file.",
      example: "disable: true",
      deprecated: true,
      setBy: "switch",
    },
  ],
  mcp_server: OPENCODE_MCP_NATIVE_FIELDS,
};
