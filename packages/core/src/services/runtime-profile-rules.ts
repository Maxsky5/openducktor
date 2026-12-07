import { RUNTIME_PROFILE_VARIABLE_NAME_PATTERN, type RuntimeKind } from "@openducktor/contracts";

export type RuntimeProfileRules = {
  readonly loginFolderVariable: "CLAUDE_CONFIG_DIR" | "CODEX_HOME" | null;
  readonly acceptsArguments: boolean;
  readonly refusedVariables: readonly string[];
  readonly refusedVariablePrefixes: readonly string[];
  readonly blockedOptions: readonly string[];
  readonly blockedTokens: readonly string[];
  readonly blockedConfigKeyPrefixes: readonly string[];
};

export type RuntimeProfileVariableIssue = {
  readonly index: number;
  readonly name: string;
  readonly inlineMessage: string;
  readonly summaryMessage: string;
};

export type RuntimeProfileArgumentIssue = {
  readonly index: number;
  readonly argument: string;
  readonly inlineMessage: string;
  readonly summaryMessage: string;
};

const COMMON_REFUSED_VARIABLES = [
  "HOME",
  "USERPROFILE",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "OPENDUCKTOR_CONTROL_TOKEN",
  "OPENDUCKTOR_APP_TOKEN",
  "VITE_ODT_BROWSER_BACKEND_URL",
  "VITE_ODT_BROWSER_AUTH_TOKEN",
] as const;

const COMMON_REFUSED_VARIABLE_PREFIXES = ["ODT_"] as const;

/**
 * Per-harness profile rules derived from opencode 2.4.3, codex-cli 0.173.0, claude 2.1.334,
 * Claude Agent SDK 0.3.330, and agy 1.5.22.
 */
export const RUNTIME_PROFILE_RULES = {
  opencode: {
    loginFolderVariable: null,
    acceptsArguments: true,
    refusedVariables: [
      ...COMMON_REFUSED_VARIABLES,
      "OPENCODE_PASSWORD",
      "OPENCODE_SERVER_PASSWORD",
      "OPENCODE_SERVER_USERNAME",
      "XDG_DATA_HOME",
      "OPENCODE_DB",
    ],
    refusedVariablePrefixes: [...COMMON_REFUSED_VARIABLE_PREFIXES],
    blockedOptions: [
      "--stdio",
      "--port",
      "--hostname",
      "--cors",
      "--service",
      "--wizard",
      "--completions",
      "-h",
      "--help",
      "-v",
      "--version",
    ],
    blockedTokens: [],
    blockedConfigKeyPrefixes: [],
  },
  codex: {
    loginFolderVariable: "CODEX_HOME",
    acceptsArguments: true,
    refusedVariables: [...COMMON_REFUSED_VARIABLES],
    refusedVariablePrefixes: [...COMMON_REFUSED_VARIABLE_PREFIXES, "CODEX_MANAGED_"],
    blockedOptions: [
      "--listen",
      "--stdio",
      "--ws-auth",
      "--ws-token-file",
      "--ws-token-sha256",
      "--ws-shared-secret-file",
      "--startup-sign-out",
      "--print-startup-config",
      "-h",
      "--help",
      "-V",
      "--version",
    ],
    blockedTokens: ["daemon", "proxy", "generate-ts", "generate-json-schema", "help"],
    blockedConfigKeyPrefixes: ["mcp_servers.openducktor"],
  },
  claude: {
    loginFolderVariable: "CLAUDE_CONFIG_DIR",
    acceptsArguments: true,
    refusedVariables: [
      ...COMMON_REFUSED_VARIABLES,
      "CLAUDE_SECURESTORAGE_CONFIG_DIR",
      "CLAUDE_CODE_ENTRYPOINT",
      "CLAUDE_AGENT_SDK_CLIENT_APP",
      "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS",
      "CLAUDE_CODE_RESUME_INTERRUPTED_TURN",
      "CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS",
      "MCP_CONNECTION_NONBLOCKING",
      "ENABLE_CLAUDEAI_MCP_SERVERS",
    ],
    refusedVariablePrefixes: [...COMMON_REFUSED_VARIABLE_PREFIXES],
    blockedOptions: [
      // SDK 0.3.330 owned flags (excluding --betas, --debug, --debug-file, --plugin-dir, --max-budget-usd)
      "--output-format",
      "--verbose",
      "--input-format",
      "--thinking",
      "--max-thinking-tokens",
      "--thinking-display",
      "--effort",
      "--max-turns",
      "--task-budget",
      "--model",
      "--agent",
      "--json-schema",
      "--permission-prompt-tool",
      "--permission-prompts",
      "--continue",
      "--resume",
      "--channels",
      "--allowedTools",
      "--disallowedTools",
      "--tools",
      "--mcp-config",
      "--setting-sources",
      "--strict-mcp-config",
      "--permission-mode",
      "--allow-dangerously-skip-permissions",
      "--fallback-model",
      "--include-hook-events",
      "--include-partial-messages",
      "--session-mirror",
      "--project-config-root",
      "--add-dir",
      "--await-initialize",
      "--plugin-dir-no-mcp",
      "--fork-session",
      "--resume-session-at",
      "--resume-drops-turn",
      "--session-id",
      "--no-session-persistence",
      "--initialize-fields",
      "--managed-settings-in-initialize",
      "--managed-settings",
      "--settings",
      // Additional Claude CLI flags that interfere with host session control or permissions
      "-p",
      "--print",
      "-c",
      "-r",
      "--from-pr",
      "--teleport",
      "--cloud",
      "--environment",
      "--remote-control",
      "--remote-control-session-name-prefix",
      "--desktop",
      "--tmux",
      "-w",
      "--worktree",
      "--bg",
      "--background",
      "-n",
      "--name",
      "--dangerously-skip-permissions",
      "--allowed-tools",
      "--disallowed-tools",
      "--system-prompt",
      "--system-prompt-file",
      "--append-system-prompt",
      "--append-system-prompt-file",
      "--exclude-dynamic-system-prompt-sections",
      "--bare",
      "--safe-mode",
      "--restricted",
      "--brief",
      "--agents",
      "--forward-subagent-text",
      "--replay-user-messages",
      "-h",
      "--help",
      "-v",
      "--version",
    ],
    blockedTokens: [],
    blockedConfigKeyPrefixes: [],
  },
  antigravity: {
    loginFolderVariable: null,
    acceptsArguments: false,
    refusedVariables: [...COMMON_REFUSED_VARIABLES],
    refusedVariablePrefixes: [...COMMON_REFUSED_VARIABLE_PREFIXES],
    blockedOptions: [],
    blockedTokens: [],
    blockedConfigKeyPrefixes: [],
  },
} satisfies Record<RuntimeKind, RuntimeProfileRules>;

const profileLabel = (profileName?: string): string =>
  profileName ? `Runtime profile "${profileName}"` : "Runtime profile";

export const validateRuntimeProfileVariableNameIssue = (
  runtimeKind: RuntimeKind,
  name: string,
  profileName?: string,
): { readonly inlineMessage: string; readonly summaryMessage: string } | null => {
  const label = profileLabel(profileName);
  if (!RUNTIME_PROFILE_VARIABLE_NAME_PATTERN.test(name)) {
    const inlineMessage =
      "Variable names must start with a letter or _ and contain only letters, digits, and _.";
    return {
      inlineMessage,
      summaryMessage: `${label} has an invalid variable name "${name}". ${inlineMessage}`,
    };
  }
  const upperName = name.toUpperCase();
  const rules: RuntimeProfileRules = RUNTIME_PROFILE_RULES[runtimeKind];
  if (rules.loginFolderVariable && upperName === rules.loginFolderVariable.toUpperCase()) {
    return {
      inlineMessage: `Cannot set "${name}" as an environment variable. Use the login folder field instead.`,
      summaryMessage: `${label} cannot set "${name}" as an environment variable. Use the login folder field instead.`,
    };
  }
  if (
    rules.refusedVariables.some((reserved) => reserved.toUpperCase() === upperName) ||
    rules.refusedVariablePrefixes.some((prefix) => upperName.startsWith(prefix.toUpperCase()))
  ) {
    return {
      inlineMessage: `Cannot set reserved environment variable "${name}".`,
      summaryMessage: `${label} cannot set reserved environment variable "${name}".`,
    };
  }
  return null;
};

export const validateRuntimeProfileVariableName = (
  runtimeKind: RuntimeKind,
  name: string,
  profileName?: string,
): string | null =>
  validateRuntimeProfileVariableNameIssue(runtimeKind, name, profileName)?.summaryMessage ?? null;

export const validateRuntimeProfileEnvironmentIssues = (
  runtimeKind: RuntimeKind,
  environment: ReadonlyArray<{ readonly name: string }>,
  profileName?: string,
): readonly RuntimeProfileVariableIssue[] => {
  const label = profileLabel(profileName);
  const seen = new Set<string>();
  const issues: RuntimeProfileVariableIssue[] = [];
  for (let index = 0; index < environment.length; index += 1) {
    const entry = environment[index];
    if (!entry) continue;
    const nameIssue = validateRuntimeProfileVariableNameIssue(runtimeKind, entry.name, profileName);
    if (nameIssue) {
      issues.push({
        index,
        name: entry.name,
        inlineMessage: nameIssue.inlineMessage,
        summaryMessage: nameIssue.summaryMessage,
      });
      continue;
    }
    const canonicalName = entry.name.toUpperCase();
    if (seen.has(canonicalName)) {
      issues.push({
        index,
        name: entry.name,
        inlineMessage: `Variable "${entry.name}" is already defined on this profile.`,
        summaryMessage: `${label} defines duplicate environment variable "${entry.name}".`,
      });
      continue;
    }
    seen.add(canonicalName);
  }
  return issues;
};

export const validateRuntimeProfileEnvironment = (
  runtimeKind: RuntimeKind,
  environment: ReadonlyArray<{ readonly name: string }>,
  profileName?: string,
): string | null =>
  validateRuntimeProfileEnvironmentIssues(runtimeKind, environment, profileName)[0]
    ?.summaryMessage ?? null;

const isShortOption = (option: string): boolean =>
  option.startsWith("-") && !option.startsWith("--") && option.length === 2;

const matchesBlockedOption = (
  arg: string,
  blockedOption: string,
  hasShortConfigFlag: boolean,
): boolean => {
  if (arg === blockedOption) return true;
  if (arg.startsWith(`${blockedOption}=`)) return true;
  if (
    isShortOption(blockedOption) &&
    arg.startsWith("-") &&
    !arg.startsWith("--") &&
    arg.length > 2
  ) {
    if (arg.startsWith(blockedOption)) return true;
    // Skip bundled-flag cluster check for Codex `-c<key=value>` tokens.
    if (hasShortConfigFlag && arg.startsWith("-c")) return false;
    if (/^[a-zA-Z]+$/.test(arg.slice(1)) && arg.slice(1).includes(blockedOption[1]!)) {
      return true;
    }
  }
  return false;
};

const normalizeTomlConfigKeyPath = (rawKey: string): string =>
  rawKey
    .split(".")
    .map((segment) =>
      segment
        .trim()
        .replace(/^['"]|['"]$/g, "")
        .trim(),
    )
    .filter((segment) => segment.length > 0)
    .join(".");

const extractCodexConfigAssignment = (
  args: readonly string[],
  index: number,
): {
  assignment: string;
  optionLabel: string;
  targetIndex: number;
  targetArgument: string;
} | null => {
  const arg = args[index] ?? "";
  if (arg === "-c" || arg === "--config") {
    const next = args[index + 1];
    return next !== undefined
      ? {
          assignment: next,
          optionLabel: `${arg} ${next}`,
          targetIndex: index + 1,
          targetArgument: next,
        }
      : null;
  }
  if (arg.startsWith("--config=")) {
    return {
      assignment: arg.slice("--config=".length),
      optionLabel: arg,
      targetIndex: index,
      targetArgument: arg,
    };
  }
  if (arg.startsWith("-c=")) {
    return {
      assignment: arg.slice("-c=".length),
      optionLabel: arg,
      targetIndex: index,
      targetArgument: arg,
    };
  }
  if (arg.startsWith("-c") && arg.length > 2) {
    return {
      assignment: arg.slice(2),
      optionLabel: arg,
      targetIndex: index,
      targetArgument: arg,
    };
  }
  return null;
};

export const validateRuntimeProfileArgumentsIssues = (
  runtimeKind: RuntimeKind,
  args: readonly string[],
  profileName?: string,
): readonly RuntimeProfileArgumentIssue[] => {
  const label = profileLabel(profileName);
  const rules: RuntimeProfileRules = RUNTIME_PROFILE_RULES[runtimeKind];
  if (!rules.acceptsArguments) {
    return args.map((argument, index) => ({
      index,
      argument,
      inlineMessage: "Does not accept launch arguments.",
      summaryMessage: `${label} does not accept launch arguments.`,
    }));
  }

  const issues: RuntimeProfileArgumentIssue[] = [];
  const hasShortConfigFlag = rules.blockedConfigKeyPrefixes.length > 0;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg.length === 0) {
      issues.push({
        index,
        argument: arg,
        inlineMessage: "Cannot include an empty launch argument.",
        summaryMessage: `${label} cannot include an empty launch argument.`,
      });
      continue;
    }

    if (arg === "--") {
      issues.push({
        index,
        argument: arg,
        inlineMessage: 'Cannot use "--" in launch arguments because host-owned options follow.',
        summaryMessage: `${label} cannot use "--" in launch arguments because host-owned options follow.`,
      });
      continue;
    }

    if (rules.blockedTokens.includes(arg)) {
      issues.push({
        index,
        argument: arg,
        inlineMessage: `Cannot use blocked launch argument "${arg}".`,
        summaryMessage: `${label} cannot use blocked launch argument "${arg}".`,
      });
      continue;
    }

    const blockedOption = rules.blockedOptions.find((blocked) =>
      matchesBlockedOption(arg, blocked, hasShortConfigFlag),
    );
    if (blockedOption) {
      issues.push({
        index,
        argument: arg,
        inlineMessage: `Cannot use blocked launch option "${blockedOption}".`,
        summaryMessage: `${label} cannot use blocked launch option "${blockedOption}".`,
      });
      continue;
    }

    if (hasShortConfigFlag) {
      if ((arg === "-c" || arg === "--config") && args[index + 1] === undefined) {
        issues.push({
          index,
          argument: arg,
          inlineMessage: `Launch option "${arg}" requires a value.`,
          summaryMessage: `${label} has launch option "${arg}" without a value.`,
        });
        continue;
      }
      const configOverride = extractCodexConfigAssignment(args, index);
      if (configOverride) {
        const rawKey = configOverride.assignment.split("=", 1)[0]?.trim() ?? "";
        const key = normalizeTomlConfigKeyPath(rawKey);
        const blockedPrefix = rules.blockedConfigKeyPrefixes.find(
          (prefix) =>
            key === prefix ||
            key.startsWith(`${prefix}.`) ||
            (key.length > 0 && prefix.startsWith(`${key}.`)),
        );
        if (blockedPrefix) {
          issues.push({
            index: configOverride.targetIndex,
            argument: configOverride.targetArgument,
            inlineMessage: `Cannot override host-managed configuration "${key}" with "${configOverride.optionLabel}".`,
            summaryMessage: `${label} cannot override host-managed configuration "${key}" with "${configOverride.optionLabel}".`,
          });
          if (configOverride.targetIndex > index) {
            index = configOverride.targetIndex;
          }
        }
      }
    }
  }

  return issues;
};

export const validateRuntimeProfileArguments = (
  runtimeKind: RuntimeKind,
  args: readonly string[],
  profileName?: string,
): string | null =>
  validateRuntimeProfileArgumentsIssues(runtimeKind, args, profileName)[0]?.summaryMessage ?? null;
