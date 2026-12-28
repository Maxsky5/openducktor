import type { AgentAssetNativeFields } from "@openducktor/contracts";
import { CLAUDE_MCP_NATIVE_FIELDS } from "./claude-mcp-native-fields";
import { nativeFields } from "./native-field-table";

/**
 * The native fields that Claude Code 2.1.334 reads, from the Claude Code docs and the schemas in
 * the binary. A field with `setBy` is one that OpenDucktor writes in another place. Every other
 * field is an option of the editor.
 */
export const CLAUDE_NATIVE_FIELDS: AgentAssetNativeFields = {
  skill: nativeFields([
    {
      key: "name",
      type: "string",
      description: "Sets the command name of the skill. The limit is 256 characters.",
      example: "name: deploy-release",
      setBy: "name",
    },
    {
      key: "description",
      type: "string",
      description: "Tells Claude what the skill does and when to use it.",
      example: "description: Deploys a release to production.",
      setBy: "description",
    },
    {
      key: "when_to_use",
      type: "string",
      description: "Adds the requests that make Claude use the skill.",
      example: "when_to_use: Use when the user asks to deploy a release.",
    },
    {
      key: "argument-hint",
      type: "string",
      description: "Shows the expected arguments in the command menu.",
      example: 'argument-hint: "[issue-number]"',
    },
    {
      key: "arguments",
      type: "string_list",
      description: "Names the arguments that the skill text uses as $name, in position order.",
      example: "arguments: [issue, branch]",
    },
    {
      key: "disable-model-invocation",
      type: "boolean",
      description: "true stops Claude from running the skill. Only a user can run it with /name.",
      example: "disable-model-invocation: true",
      setBy: "invocation",
    },
    {
      key: "user-invocable",
      type: "boolean",
      description: "false hides the skill from the / menu. Only Claude can run it.",
      example: "user-invocable: false",
      setBy: "invocation",
    },
    {
      key: "allowed-tools",
      type: "string_list",
      description:
        "Gives the tools that Claude uses without asking during the turn that runs the skill.",
      example: "allowed-tools: Bash(git add *) Read",
    },
    {
      key: "disallowed-tools",
      type: "string_list",
      description: "Removes tools from Claude while the skill runs.",
      example: "disallowed-tools: [AskUserQuestion]",
    },
    {
      key: "model",
      type: "string",
      values: ["inherit", "sonnet", "opus", "haiku", "fable"],
      description:
        "Sets the model of the turn when a user runs the skill with `/name`. With `context: fork`, it sets the model of the subagent.",
      example: "model: sonnet",
      models: true,
    },
    {
      key: "effort",
      type: "enum",
      values: ["low", "medium", "high", "xhigh", "max"],
      description:
        "Sets the effort of the turn, or of the forked subagent. Claude also accepts an integer.",
      example: "effort: high",
    },
    {
      key: "context",
      type: "enum",
      values: ["fork", "inline"],
      description:
        "fork runs the skill in a forked subagent. inline runs it in the current conversation.",
      example: "context: fork",
      default: "inline",
    },
    {
      key: "agent",
      type: "string",
      values: ["Explore", "Plan", "general-purpose"],
      description: "Names the subagent type that runs the skill.",
      example: "agent: Explore",
      requires: { key: "context", value: "fork" },
    },
    {
      key: "background",
      type: "boolean",
      description: "false makes the turn wait for the result of the subagent.",
      example: "background: false",
      requires: { key: "context", value: "fork" },
    },
    {
      key: "hooks",
      type: "object",
      description: "Adds hooks while the skill runs, in the shape of the settings.json hooks.",
      example:
        'hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: command, command: ./check.sh }] }] }',
    },
    {
      key: "paths",
      type: "string_list",
      description: "Gives the glob patterns of the files that turn on the skill.",
      example: 'paths: ["src/**/*.ts"]',
    },
    {
      key: "shell",
      type: "enum",
      values: ["bash", "powershell"],
      description: "Sets the shell of the `!command` blocks of the skill.",
      example: "shell: powershell",
      default: "bash",
    },
    {
      key: "metadata",
      type: "object",
      description: "Holds your own key-value data. Claude Code keeps it and does not act on it.",
      example: "metadata: { owner: platform-team }",
    },
    {
      key: "compatibility",
      type: "string",
      description:
        "Tells what the skill needs, in up to 500 characters. Claude reads it only in claude.ai chat sessions.",
      example: "compatibility: Requires git and Node.js 20.",
    },
  ]),
  subagent: nativeFields([
    {
      key: "name",
      type: "string",
      description:
        "Sets the unique name of the subagent. It cannot contain a colon or start with a hyphen, and the limit is 256 characters.",
      example: "name: code-reviewer",
      setBy: "name",
    },
    {
      key: "description",
      type: "string",
      description: "Tells Claude when to give a task to the subagent.",
      example: "description: Reviews code after each change.",
      setBy: "description",
    },
    {
      key: "model",
      type: "string",
      values: ["inherit", "sonnet", "opus", "haiku", "fable"],
      description: "Sets the model of the subagent: an alias, a full model ID, or inherit.",
      example: "model: sonnet",
      setBy: "model",
    },
    {
      key: "effort",
      type: "enum",
      values: ["low", "medium", "high", "xhigh", "max"],
      description: "Sets the effort of the subagent. Claude also accepts an integer.",
      example: "effort: high",
      setBy: "model",
    },
    {
      key: "tools",
      type: "string_list",
      description:
        "Gives the tools that the subagent can use. Without it, or with *, the subagent gets all tools.",
      example: "tools: Read, Grep, Glob",
    },
    {
      key: "disallowedTools",
      type: "string_list",
      description: "Removes tools from the tools of the subagent.",
      example: "disallowedTools: Write, Edit",
    },
    {
      key: "permissionMode",
      type: "enum",
      values: ["default", "acceptEdits", "auto", "dontAsk", "bypassPermissions", "plan", "manual"],
      description: "Sets the permission mode of the subagent. manual is the same as default.",
      example: "permissionMode: acceptEdits",
    },
    {
      key: "maxTurns",
      type: "number",
      description: "Stops the subagent after this number of turns.",
      example: "maxTurns: 20",
    },
    {
      key: "autoCompactWindow",
      type: "number",
      description:
        "Sets the token count at which the subagent compacts its context. The minimum is 100000.",
      example: "autoCompactWindow: 150000",
    },
    {
      key: "skills",
      type: "string_list",
      description: "Loads the full text of these skills when the subagent starts.",
      example: "skills: [api-conventions, testing]",
    },
    {
      key: "mcpServers",
      type: "object",
      description:
        "Adds MCP servers to the subagent. Each item is a server name or a map from a name to a full server entry.",
      example: "mcpServers:\n  - slack",
    },
    {
      key: "hooks",
      type: "object",
      description: "Adds hooks that run only while the subagent runs.",
      example:
        'hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: command, command: ./validate.sh }] }] }',
    },
    {
      key: "memory",
      type: "enum",
      values: ["user", "project", "local"],
      description: "Turns on persistent memory files at the chosen scope.",
      example: "memory: project",
    },
    {
      key: "background",
      type: "boolean",
      description: "true keeps the subagent in the background, also when Claude asks to wait.",
      example: "background: true",
    },
    {
      key: "omitClaudeMd",
      type: "boolean",
      description: "true starts the subagent without the user, project, and local CLAUDE.md files.",
      example: "omitClaudeMd: true",
    },
    {
      key: "isolation",
      type: "enum",
      values: ["worktree", "remote"],
      description:
        "worktree runs the subagent in a temporary git worktree. remote runs it in a remote environment.",
      example: "isolation: worktree",
    },
    {
      key: "color",
      type: "enum",
      values: ["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"],
      description: "Sets the color of the subagent in the task list and the transcript.",
      example: "color: cyan",
    },
    {
      key: "initialPrompt",
      type: "string",
      description:
        "Sends this text as the first turn when the agent runs as the main session agent.",
      example: "initialPrompt: /review-pr",
    },
    {
      key: "experimental.cacheTtl",
      type: "enum",
      values: ["5m", "1h"],
      description: "Sets the lifetime of the prompt cache of the subagent requests.",
      example: "experimental:\n  cacheTtl: 1h",
    },
    {
      key: "observer",
      type: "string",
      description:
        "Names up to four agents, split by commas, that watch this agent in the background.",
      example: "observer: security-watcher",
    },
    {
      key: "observerMessage",
      type: "string",
      description: "Adds this text to each activity summary that the observers get.",
      example: "observerMessage: Flag any write outside src/.",
    },
    {
      key: "observeSubagents",
      type: "boolean",
      description: "false stops the subagents of this agent from getting its observers.",
      example: "observeSubagents: false",
    },
    {
      key: "observeToolResults",
      type: "boolean",
      description: "On an observer, false removes tool results from its activity summaries.",
      example: "observeToolResults: false",
    },
  ]),
  mcp_server: CLAUDE_MCP_NATIVE_FIELDS,
};
