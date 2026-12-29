import type { AgentAssetNativeFields } from "@openducktor/contracts";
import { CODEX_MCP_NATIVE_FIELDS } from "./codex-mcp-native-fields";
import { nativeFields } from "./native-field-table";

/**
 * The native fields that Codex 0.173.0 reads, from the codex-rs source at tag `rust-v0.173.0`. A
 * subagent file is TOML, so a nested field is a dotted key. The `interface` and `policy` fields of
 * a skill are in its `agents/openai.yaml` file. A field with `setBy` is one that OpenDucktor
 * writes in another place. Every other field is an option of the editor.
 */
export const CODEX_NATIVE_FIELDS: AgentAssetNativeFields = {
  skill: nativeFields([
    {
      key: "name",
      type: "string",
      description:
        "Gives the name of the skill. The limit is 64 characters. If you omit it, Codex uses the folder name.",
      example: "name: review-pr",
      setBy: "name",
    },
    {
      key: "description",
      type: "string",
      description: "Tells Codex when to use the skill. Codex does not load a skill without it.",
      example: "description: Review a pull request. Use when the user asks for a review.",
      setBy: "description",
    },
    {
      key: "metadata.short-description",
      type: "string",
      description:
        "Gives a short description for the skill lists. interface.short_description in agents/openai.yaml replaces it.",
      example: "metadata:\n  short-description: Review a pull request",
      label: "Short description (SKILL.md)",
    },
    {
      key: "interface.display_name",
      type: "string",
      description: "Gives the name that the skill lists show. The limit is 64 characters.",
      example: 'interface:\n  display_name: "PR review"',
      file: "agents/openai.yaml",
    },
    {
      key: "interface.short_description",
      type: "string",
      description:
        "Gives the short description that the skill lists show. The limit is 1024 characters.",
      example: 'interface:\n  short_description: "Review a pull request"',
      file: "agents/openai.yaml",
    },
    {
      key: "interface.icon_small",
      type: "string",
      description:
        "Gives the relative path of the small icon. The path must be in the assets folder of the skill.",
      example: 'interface:\n  icon_small: "./assets/small-logo.svg"',
      file: "agents/openai.yaml",
    },
    {
      key: "interface.icon_large",
      type: "string",
      description:
        "Gives the relative path of the large icon. The path must be in the assets folder of the skill.",
      example: 'interface:\n  icon_large: "./assets/large-logo.png"',
      file: "agents/openai.yaml",
    },
    {
      key: "interface.brand_color",
      type: "string",
      description: "Gives the color of the skill as #RRGGBB. Codex ignores other formats.",
      example: 'interface:\n  brand_color: "#3B82F6"',
      file: "agents/openai.yaml",
    },
    {
      key: "interface.default_prompt",
      type: "string",
      description:
        "Gives the prompt that the app puts around the skill when you select it. The limit is 1024 characters.",
      example: 'interface:\n  default_prompt: "Review this branch with $review-pr"',
      file: "agents/openai.yaml",
    },
    {
      key: "policy.allow_implicit_invocation",
      type: "boolean",
      description:
        "False stops the model from using the skill by itself. A user can still call it with $name.",
      example: "policy:\n  allow_implicit_invocation: false",
      default: "true",
      setBy: "invocation",
      file: "agents/openai.yaml",
    },
    {
      key: "policy.products",
      type: "string_list",
      values: ["codex", "chatgpt", "atlas"],
      description:
        "Gives the only products that show the skill. Codex hides the skill when the list does not contain codex. An empty list allows all products.",
      example: "policy:\n  products: [codex]",
      file: "agents/openai.yaml",
    },
  ]),
  subagent: nativeFields([
    {
      key: "name",
      type: "string",
      description:
        "Gives the name that Codex uses to start the agent. A file in an agents folder must have it.",
      example: 'name = "reviewer"',
      setBy: "name",
    },
    {
      key: "description",
      type: "string",
      description: "Tells Codex when to use the agent. Codex ignores a role without it.",
      example: 'description = "Use for code review."',
      setBy: "description",
    },
    {
      key: "developer_instructions",
      type: "string",
      description:
        "Gives the instructions of the agent. A file in an agents folder must have it, and it cannot be blank.",
      example: 'developer_instructions = "Review the diff. Report bugs only."',
      setBy: "instructions",
    },
    {
      key: "nickname_candidates",
      type: "string_list",
      description:
        "Gives nicknames for the agents that Codex starts with this role. Use ASCII letters, digits, spaces, hyphens, and underscores, with no duplicates.",
      example: 'nickname_candidates = ["Scout", "Ranger"]',
    },
    {
      key: "model",
      type: "string",
      description: "Sets the model of the agent. It replaces the value from the spawn request.",
      example: 'model = "gpt-6.2-sol"',
      setBy: "model",
    },
    {
      key: "model_reasoning_effort",
      type: "enum",
      values: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"],
      description:
        "Sets the reasoning effort of the agent. Codex also accepts other values that the model declares.",
      example: 'model_reasoning_effort = "high"',
      setBy: "model",
    },
    {
      key: "model_reasoning_summary",
      type: "enum",
      values: ["auto", "concise", "detailed", "none"],
      description: "Sets how much reasoning summary the model of the agent returns.",
      example: 'model_reasoning_summary = "concise"',
    },
    {
      key: "model_verbosity",
      type: "enum",
      values: ["low", "medium", "high"],
      description: "Sets the length of the answers of the model of the agent.",
      example: 'model_verbosity = "low"',
    },
    {
      key: "personality",
      type: "enum",
      values: ["none", "friendly", "pragmatic"],
      description: "Only none has an effect: it removes the built-in personality.",
      example: 'personality = "none"',
      deprecated: true,
    },
    {
      key: "features.shell_tool",
      type: "boolean",
      values: ["false"],
      description: "false removes the shell tool from the agent.",
      example: "features.shell_tool = false",
    },
    {
      key: "features.apps",
      type: "boolean",
      values: ["false"],
      description: "false turns off apps for the agent.",
      example: "features.apps = false",
    },
    {
      key: "features.connectors",
      type: "boolean",
      description: "Old name of features.apps. false turns off apps for the agent.",
      example: "features.connectors = false",
      deprecated: true,
    },
    {
      key: "features.plugins",
      type: "boolean",
      values: ["false"],
      description: "false turns off plugins for the agent.",
      example: "features.plugins = false",
    },
    {
      key: "features.memories",
      type: "boolean",
      values: ["false"],
      description: "false turns off the memory tool for the agent.",
      example: "features.memories = false",
    },
    {
      key: "features.memory_tool",
      type: "boolean",
      description: "Old name of features.memories. false turns off the memory tool for the agent.",
      example: "features.memory_tool = false",
      deprecated: true,
    },
    {
      key: "features.request_permissions_tool",
      type: "boolean",
      values: ["false"],
      description: "false removes the tool that asks for permissions.",
      example: "features.request_permissions_tool = false",
    },
    {
      key: "skills.include_instructions",
      type: "boolean",
      values: ["false"],
      description: "false removes the automatic skills instructions of the agent.",
      example: "skills.include_instructions = false",
    },
    {
      key: "skills.bundled.enabled",
      type: "boolean",
      values: ["false"],
      description: "false turns off the bundled skills for the agent.",
      example: "skills.bundled.enabled = false",
    },
    {
      key: "skills.config",
      type: "object",
      description:
        "Lists skills to turn off for the agent. Codex keeps only the entries with enabled = false.",
      example: 'skills.config = [{ name = "deploy", enabled = false }]',
    },
  ]),
  mcp_server: CODEX_MCP_NATIVE_FIELDS,
};
