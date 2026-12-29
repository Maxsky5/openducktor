import type { AgentChatMessageMeta } from "@openducktor/frontend-core/types/agent-orchestrator";
import { z } from "zod";

export type ToolMessageMeta = Extract<NonNullable<AgentChatMessageMeta>, { kind: "tool" }>;

const SHELL_TOOL_NAMES = new Set(["bash", "shell", "exec", "command"]);
const stringValueSchema = z.string();

const SHELL_COMMAND_PREFIX_PATTERN = String.raw`(?:^|[;&|\n({!]\s*)`;
const SHELL_ENV_PREFIX_PATTERN = String.raw`(?:(?:[a-z_][a-z0-9_]*=\S+\s+)|(?:env\s+(?:[a-z_][a-z0-9_]*=\S+\s+)+))*`;

const shellCommandPattern = (commandNames: readonly string[]): RegExp =>
  new RegExp(
    `${SHELL_COMMAND_PREFIX_PATTERN}${SHELL_ENV_PREFIX_PATTERN}(?:${commandNames.join("|")})\\b`,
    "i",
  );

const GIT_COMMAND_PATTERN = new RegExp(
  `${SHELL_COMMAND_PREFIX_PATTERN}${SHELL_ENV_PREFIX_PATTERN}(?:rtk\\s+)?git\\b`,
  "i",
);

const FILE_MUTATION_COMMAND_NAMES = [
  "rm",
  "mv",
  "cp",
  "mkdir",
  "rmdir",
  "touch",
  "chmod",
  "chown",
  "truncate",
  "ln",
  "tar",
  "unzip",
  "rsync",
] as const;

/** Edit tools whose adapters give them the generic tool type. */
const GENERIC_EDIT_TOOL_NAMES = new Set(["multi_edit", "ast_grep_replace", "lsp_rename"]);

const GIT_PANEL_REFRESH_SHELL_PATTERNS_BY_REASON = {
  gitState: [GIT_COMMAND_PATTERN],
  fileMutation: [shellCommandPattern(FILE_MUTATION_COMMAND_NAMES)],
  inPlaceEdit: [/\b(?:sed|perl)\s+(?:-[a-z]*\s+)*-[a-z]*i[a-z]*(?:\s|$)/],
  redirectWrite: [/>+\s*[^&=]/, /\btee\b/],
} as const satisfies Record<string, readonly RegExp[]>;

const GIT_PANEL_REFRESH_SHELL_PATTERNS = Object.values(
  GIT_PANEL_REFRESH_SHELL_PATTERNS_BY_REASON,
).flat();

const shouldRefreshGitPanelAfterShellCommand = (command: string): boolean => {
  const normalized = command.trim().toLowerCase();
  return (
    normalized.length > 0 &&
    GIT_PANEL_REFRESH_SHELL_PATTERNS.some((pattern) => pattern.test(normalized))
  );
};

export const shouldRefreshGitPanelAfterToolCompletion = (meta: ToolMessageMeta): boolean => {
  const toolName = meta.tool.trim().toLowerCase();
  const toolType = meta.toolType;
  if (GENERIC_EDIT_TOOL_NAMES.has(toolName) || toolType === "file_edit") {
    return true;
  }

  const commandResult = stringValueSchema.safeParse(meta.input?.command);
  const command = commandResult.success ? commandResult.data : "";
  if (SHELL_TOOL_NAMES.has(toolName) || toolType === "bash") {
    return shouldRefreshGitPanelAfterShellCommand(command);
  }

  return false;
};
