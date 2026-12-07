import type { AgentInfo, SlashCommand } from "@anthropic-ai/claude-agent-sdk";
import {
  MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
  skillCatalogSchema,
  slashCommandCatalogSchema,
  subagentCatalogSchema,
} from "@openducktor/contracts";
import type { AgentEvent, AgentSkillCatalog, AgentSubagentCatalog } from "@openducktor/core";

type ClaudeSlashCommandCatalog = Extract<
  AgentEvent,
  { type: "runtime_slash_commands_changed" }
>["catalog"];

const HIDDEN_CLAUDE_SLASH_COMMANDS = new Set([
  "__remote-workflow",
  "agents",
  "clear",
  "color",
  "config",
  "design",
  "design-consent",
  "design-revoke",
  "design-sync",
  "effort",
  "fast",
  "heapdump",
  "insights",
  "mcp",
  "model",
  "reload-skills",
  "rename",
  "team-onboarding",
  "workflow-launch-exec",
]);

// supportedCommands() mixes fixed Claude commands, bundled workflows, skills,
// and external prompts. Keep entries marked "Skill" in Claude's reference and
// exclude the fixed commands and bundled workflows:
// https://code.claude.com/docs/en/commands#commands
const CLAUDE_NON_SKILL_COMMANDS = new Set([
  "__remote-workflow",
  "add-dir",
  "advisor",
  "agents",
  "autofix-pr",
  "background",
  "branch",
  "btw",
  "bug",
  "cd",
  "chrome",
  "clear",
  "color",
  "compact",
  "config",
  "context",
  "copy",
  "cost",
  "deep-research",
  "design",
  "design-consent",
  "design-login",
  "design-revoke",
  "desktop",
  "diff",
  "effort",
  "exit",
  "export",
  "fast",
  "feedback",
  "focus",
  "fork",
  "goal",
  "heapdump",
  "help",
  "hooks",
  "ide",
  "init",
  "insights",
  "install-github-app",
  "install-slack-app",
  "keybindings",
  "login",
  "logout",
  "mcp",
  "memory",
  "mobile",
  "model",
  "passes",
  "permissions",
  "plan",
  "plugin",
  "powerup",
  "pr-comments",
  "privacy-settings",
  "radio",
  "recap",
  "release-notes",
  "reload-plugins",
  "reload-skills",
  "remote-control",
  "remote-env",
  "rename",
  "resume",
  "review",
  "rewind",
  "sandbox",
  "schedule",
  "scroll-speed",
  "security-review",
  "setup-bedrock",
  "setup-vertex",
  "skills",
  "stats",
  "status",
  "statusline",
  "stickers",
  "stop",
  "subtask",
  "tasks",
  "team-onboarding",
  "teleport",
  "terminal-setup",
  "theme",
  "tui",
  "ultraplan",
  "ultrareview",
  "upgrade",
  "usage",
  "usage-credits",
  "vim",
  "voice",
  "web-setup",
  "workflow-launch-exec",
  "workflows",
]);

const isClaudeSkillCommand = (command: SlashCommand): boolean =>
  !HIDDEN_CLAUDE_SLASH_COMMANDS.has(command.name) && !CLAUDE_NON_SKILL_COMMANDS.has(command.name);

export const toClaudeSlashCommandCatalog = (
  commands: SlashCommand[],
): ClaudeSlashCommandCatalog => {
  // Claude command references are addressable by name. Inherited scopes may expose
  // multiple definitions for that name, so publish the first SDK entry once.
  const commandsByName = new Map<string, SlashCommand>();
  for (const command of commands) {
    if (!HIDDEN_CLAUDE_SLASH_COMMANDS.has(command.name) && !commandsByName.has(command.name)) {
      commandsByName.set(command.name, command);
    }
  }

  const catalog: ClaudeSlashCommandCatalog = {
    commands: [...commandsByName.values()]
      .map((command) =>
        command.name === MANUAL_SESSION_COMPACTION_SLASH_COMMAND.trigger
          ? MANUAL_SESSION_COMPACTION_SLASH_COMMAND
          : (() => {
              const item: ClaudeSlashCommandCatalog["commands"][number] = {
                id: command.name,
                trigger: command.name,
                title: command.name,
                source: isClaudeSkillCommand(command) ? ("skill" as const) : ("command" as const),
                hints: command.argumentHint ? [command.argumentHint] : [],
              };
              if (command.description) {
                item.description = command.description;
              }
              return item;
            })(),
      )
      .sort((left, right) => left.trigger.localeCompare(right.trigger)),
  };
  slashCommandCatalogSchema.parse(catalog);
  return catalog;
};

export const toClaudeSkillCatalog = (commands: SlashCommand[]): AgentSkillCatalog => {
  // Claude prompt references are addressable by name. Inherited scopes may expose
  // multiple definitions for that name, so publish the first SDK entry once.
  const skillsByName = new Map<string, SlashCommand>();
  for (const command of commands) {
    if (isClaudeSkillCommand(command) && !skillsByName.has(command.name)) {
      skillsByName.set(command.name, command);
    }
  }

  return skillCatalogSchema.parse({
    skills: [...skillsByName.values()]
      .map((skill) => {
        const item: AgentSkillCatalog["skills"][number] = {
          id: skill.name,
          name: skill.name,
          path: skill.name,
          title: skill.name,
        };
        if (skill.description) {
          item.description = skill.description;
        }
        return item;
      })
      .sort((left, right) => left.name.localeCompare(right.name)),
  });
};

export const toClaudeSubagentCatalog = (agents: AgentInfo[]): AgentSubagentCatalog => {
  return subagentCatalogSchema.parse({
    subagents: agents
      .map((agent) => {
        const item: AgentSubagentCatalog["subagents"][number] = {
          id: agent.name,
          name: agent.name,
          label: agent.name,
        };
        if (agent.description) {
          item.description = agent.description;
        }
        return item;
      })
      .sort((left, right) => left.name.localeCompare(right.name)),
  });
};
