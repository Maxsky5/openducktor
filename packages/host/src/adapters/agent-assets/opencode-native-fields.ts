import type { AgentAssetNativeFields } from "@openducktor/contracts";
import { OPENCODE_MCP_NATIVE_FIELDS } from "./opencode-mcp-native-fields";
import { nativeFields } from "./native-field-table";

/**
 * The native fields that OpenCode 2.4.3 reads, from the `@opencode/schema` 2.4.3 package and the
 * docs. A field with `setBy` is one that OpenDucktor writes in another place. Every other field is
 * an option of the editor.
 */
export const OPENCODE_NATIVE_FIELDS: AgentAssetNativeFields = {
  skill: nativeFields([
    {
      key: "name",
      type: "string",
      description: "Sets the display name. The folder name stays the skill ID.",
      example: "name: Release notes",
      setBy: "name",
    },
    {
      key: "description",
      type: "string",
      description:
        "Tells the model when to use the skill. OpenCode does not show a skill without a description to the model.",
      example: "description: Writes release notes from merged pull requests",
      setBy: "description",
    },
    {
      key: "disable-model-invocation",
      type: "boolean",
      description:
        "true removes the skill from the list that the model sees. A user can still load it by its ID.",
      example: "disable-model-invocation: true",
      setBy: "invocation",
    },
    {
      key: "metadata",
      type: "object",
      description:
        "Holds free key-value data about the skill. OpenCode reads only opencode/autoinvoke from it.",
      example: "metadata:\n  author: team-a",
    },
    {
      key: "metadata.opencode/autoinvoke",
      type: "boolean",
      description:
        "false removes the skill from the list that the model sees. This value wins over disable-model-invocation.",
      example: "metadata:\n  opencode/autoinvoke: false",
      setBy: "invocation",
    },
  ]),
  subagent: nativeFields([
    {
      key: "name",
      type: "string",
      description:
        "Sets the agent ID in a Markdown file. If you do not set it, OpenCode uses the file path.",
      example: "name: reviewer",
      setBy: "name",
    },
    {
      key: "description",
      type: "string",
      description: "Tells the model when to use the agent.",
      example: "description: Reviews database migrations for safety",
      setBy: "description",
    },
    {
      key: "system",
      type: "string",
      description:
        "Replaces the base system prompt. In a Markdown file, the body is the prompt and a system field has no effect.",
      example: '"system": "Review only. Do not change files."',
      setBy: "instructions",
    },
    {
      key: "model",
      type: "string",
      description:
        "Sets the model as provider/model. A #variant suffix picks the reasoning variant.",
      example: "model: anthropic/claude-sonnet-5-5#high",
      setBy: "model",
    },
    {
      key: "variant",
      type: "string",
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
      default: "primary",
      newFileValue: "subagent",
    },
    {
      key: "hidden",
      type: "boolean",
      description:
        "Hides the agent from the subagent list of the model and from the agent picker. It is not a security control.",
      example: "hidden: true",
    },
    {
      key: "color",
      type: "string",
      description:
        "Sets the color of the agent as a six-digit hex code. OpenCode ignores a color in a different format.",
      example: 'color: "#ff6b6b"',
    },
    {
      key: "steps",
      type: "number",
      description:
        "Limits the model steps. At the limit, OpenCode asks the model for a text answer without tools.",
      example: "steps: 8",
    },
    {
      key: "disabled",
      type: "boolean",
      description: "true removes the agent.",
      example: "disabled: true",
      setBy: "switch",
    },
    {
      key: "permissions",
      type: "object",
      description:
        "Gives an ordered list of tool rules with action, resource, and effect (allow, ask, or deny). The last rule that matches wins.",
      example: 'permissions:\n  - { action: edit, resource: "*", effect: deny }',
    },
    {
      key: "tools",
      type: "object",
      description:
        "Turns tools on or off by name in a V1 file. OpenCode changes it to permission rules. Use permissions.",
      example: "tools:\n  write: false",
      deprecated: true,
    },
    {
      key: "permission",
      type: "object",
      description:
        "Sets ask, allow, or deny for each tool in a V1 file. OpenCode changes it to permissions.",
      example: "permission:\n  edit: deny",
      deprecated: true,
    },
    {
      key: "maxSteps",
      type: "number",
      description: "The old name of steps in a V1 file.",
      example: "maxSteps: 8",
      deprecated: true,
    },
    {
      key: "disable",
      type: "boolean",
      description: "The old name of disabled in a V1 file.",
      example: "disable: true",
      deprecated: true,
      setBy: "switch",
    },
  ]),
  mcp_server: OPENCODE_MCP_NATIVE_FIELDS,
};
