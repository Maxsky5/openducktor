import { runnerIdSchema, checkoutBindingsSchema } from "./runner-id-schemas";
import {
  keyedSettingsEditsSchema,
  setOrClearSchema,
  settingsFieldsPatchSchema,
} from "./settings-patch-schema";
import { claudePolicyFieldsSchema } from "./claude-policy-schemas";
import { z } from "zod";
import { workspaceIdSchema } from "./workspace-id-schemas";
import { openCodePermissionRulesSchema } from "./opencode-permission-schemas";
import { azureDevOpsRepositorySchema } from "./azure-devops-schemas";
import { gitlabRepositorySchema } from "./gitlab-schemas";
import { systemOpenInToolIdSchema } from "./system-open-schemas";
import {
  type RuntimeKind,
  knownRuntimeKindValues,
  runtimeKindSchema,
} from "./agent-runtime-schemas";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "./runtime-descriptors";
import {
  isDefaultRuntimeProfileId,
  isMismatchedDefaultRuntimeProfileId,
  resolveRuntimeProfileId,
  runtimeProfileIdSchema,
  runtimeProfileSettingsSchema,
  runtimeProfilesPatchSchema,
  runtimeProfileVariableNameSchema,
} from "./runtime-profile-schemas";
import { usageSourceSchema } from "./usage-schemas";
import { DEFAULT_REMOTE_ACCESS_SETTINGS, remoteAccessSettingsSchema } from "./remote-host-schemas";
import { wireFallbacks } from "./wire-fallbacks";
import { agentRoleSchema } from "./agent-workflow-schemas";
import {
  gitProviderConfigSchema,
  gitTargetBranchSchema,
  githubGitProviderRepositorySchema,
  DEFAULT_GLOBAL_GIT_CONFIG,
  globalGitConfigSchema,
  repoGitConfigSchema,
} from "./git-schemas";
import {
  createDefaultNotificationSettings,
  notificationSettingsSchema,
} from "./notification-schemas";
import {
  agentPromptAppendSchema,
  agentPromptOverrideSchema,
  repoPromptAppendsSchema,
  repoPromptOverridesSchema,
} from "./prompt-schemas";
import {
  workspaceAgentStudioActiveTaskSchema,
  workspaceAgentStudioStateSchema,
} from "./workspace-agent-studio-state-schemas";
import {
  workspaceAbbreviationSchema,
  workspaceTileColorSchema,
} from "./workspace-identity-schemas";
import { customAgentRoleSchema } from "./workspace-session-schemas";
import { workspaceRemovalRecordSchema } from "./workspace-lifecycle-schemas";
import { workflowIdSchema } from "./workflow-condition-schemas";
import { sharedSettingOverridesSchema } from "./shared-setting-key-schemas";

export const DEFAULT_BRANCH_PREFIX = "odt";
export const CHAT_DIFF_STYLE_VALUES = ["split", "unified"] as const;
export const CHAT_DIFF_INDICATOR_VALUES = ["bars", "classic", "none"] as const;
export const CHAT_DIFF_HEIGHT_VALUES = ["full", "scroll"] as const;
export const CHAT_LINE_OVERFLOW_VALUES = ["wrap", "scroll"] as const;
export const CHAT_HUNK_SEPARATOR_VALUES = [
  "line-info",
  "line-info-basic",
  "metadata",
  "simple",
] as const;
export const HORIZONTAL_SCROLLBAR_VISIBILITY_VALUES = ["system", "show", "hide"] as const;
export const THEME_PREFERENCE_VALUES = ["system", "light", "dark", "midnight"] as const;
export const APP_PLATFORM_VALUES = ["win32", "linux", "darwin"] as const;

const DEFAULT_SOFT_GUARDRAILS = {
  cpuHighWatermarkPercent: 85,
  minFreeMemoryMb: 2048,
  backoffSeconds: 30,
} as const;

export const DEFAULT_CHAT_SETTINGS = {
  steerMessagesByDefault: false,
  showThinkingMessages: false,
  groupToolCalls: true,
  collapseFinishedToolCalls: true,
  expandFileDiffsByDefault: true,
  diffStyle: "split",
  diffIndicators: "bars",
  diffHeight: "full",
  lineOverflow: "wrap",
  hunkSeparators: "line-info",
  showConversationMinimap: true,
  autoResumeAfterUsageLimits: true,
  composerPredictions: true,
} as const;
export const DEFAULT_GENERAL_SETTINGS = {
  openAgentStudioTabOnBackgroundSessionStart: true,
} as const;
export const DEFAULT_APPEARANCE_SETTINGS = {
  horizontalScrollbarVisibility: "system",
  sidebarSessionGrouping: "task",
} as const;
export const SIDEBAR_SESSION_GROUPING_VALUES = ["task", "none"] as const;
export const DEFAULT_REUSABLE_PROMPTS = [] as const;
export const DEFAULT_KANBAN_SETTINGS = {
  doneVisibleDays: 1,
  emptyColumnDisplay: "show",
  taskCardView: "normal",
} as const;
export const KANBAN_EMPTY_COLUMN_DISPLAY_VALUES = ["show", "hidden", "collapsed"] as const;
export const KANBAN_TASK_CARD_VIEW_VALUES = ["normal", "compact"] as const;
const DEFAULT_THEME_PREFERENCE = "system" as const;

export const CODEX_SANDBOX_MODE_VALUES = [
  "read-only",
  "workspace-write",
  "danger-full-access",
] as const;
export const CODEX_APPROVAL_POLICY_VALUES = ["untrusted", "on-request", "never"] as const;
export const CODEX_APPROVALS_REVIEWER_VALUES = ["user", "auto_review"] as const;

export const DEFAULT_CODEX_RUNTIME_POLICY = {
  sandboxMode: "workspace-write",
  approvalPolicy: "on-request",
  approvalsReviewer: "auto_review",
  commandNetworkAccess: false,
} as const;

const createDefaultCodexRuntimePolicy = (): CodexPolicyFields => ({
  ...DEFAULT_CODEX_RUNTIME_POLICY,
});

const nullableToOptional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (value === null ? undefined : value), schema.optional());

const trimmedRequiredString = (field: string) =>
  z
    .string()
    .transform((value) => value.trim())
    .refine((value) => value.length > 0, `${field} cannot be blank.`);

const persistedAgentRuntimeEnabledConfigV2Schema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();
export const agentRuntimeEnabledConfigSchema = persistedAgentRuntimeEnabledConfigV2Schema
  .extend({
    executablePath: z.string(),
  })
  .strict();
export const agentRuntimeConfigSchema = agentRuntimeEnabledConfigSchema;
export type AgentRuntimeEnabledConfig = z.infer<typeof agentRuntimeEnabledConfigSchema>;

export const codexSandboxModeSchema = z.enum(CODEX_SANDBOX_MODE_VALUES);
export const codexApprovalPolicySchema = z.enum(CODEX_APPROVAL_POLICY_VALUES);
export const codexApprovalsReviewerSchema = z.enum(CODEX_APPROVALS_REVIEWER_VALUES);

export const codexPolicyFieldsSchema = z
  .object({
    sandboxMode: codexSandboxModeSchema.default(DEFAULT_CODEX_RUNTIME_POLICY.sandboxMode),
    approvalPolicy: codexApprovalPolicySchema.default(DEFAULT_CODEX_RUNTIME_POLICY.approvalPolicy),
    approvalsReviewer: codexApprovalsReviewerSchema.default(
      DEFAULT_CODEX_RUNTIME_POLICY.approvalsReviewer,
    ),
    commandNetworkAccess: z.boolean().default(DEFAULT_CODEX_RUNTIME_POLICY.commandNetworkAccess),
  })
  .strict();
export type CodexPolicyFields = z.infer<typeof codexPolicyFieldsSchema>;

const codexRoleOverrideSchema = z
  .object({
    sandboxMode: codexSandboxModeSchema.optional(),
    approvalPolicy: codexApprovalPolicySchema.optional(),
    approvalsReviewer: codexApprovalsReviewerSchema.optional(),
    commandNetworkAccess: z.boolean().optional(),
  })
  .strict();
export type CodexRoleOverride = z.infer<typeof codexRoleOverrideSchema>;
/** Keyed by role ID. The host checks the IDs and the write access of each role against the workflow. */
const codexRoleOverridesSchema = z.partialRecord(agentRoleSchema, codexRoleOverrideSchema);

const persistedCodexRuntimeConfigV2Schema = persistedAgentRuntimeEnabledConfigV2Schema
  .extend({
    defaults: codexPolicyFieldsSchema.default(() => createDefaultCodexRuntimePolicy()),
    roleOverrides: codexRoleOverridesSchema.default({}),
  })
  .strict();

export const codexRuntimeConfigSchema = agentRuntimeEnabledConfigSchema
  .extend({
    defaults: codexPolicyFieldsSchema.default(() => createDefaultCodexRuntimePolicy()),
    roleOverrides: codexRoleOverridesSchema.default({}),
  })
  .strict();
export type CodexRuntimeConfig = z.infer<typeof codexRuntimeConfigSchema>;

export const claudeRuntimeConfigSchema = agentRuntimeEnabledConfigSchema
  .extend({
    defaults: claudePolicyFieldsSchema.default({}),
    roleOverrides: z.partialRecord(agentRoleSchema, claudePolicyFieldsSchema).default({}),
  })
  .strict();
export type ClaudeRuntimeConfig = z.infer<typeof claudeRuntimeConfigSchema>;

export const openCodeRuntimeConfigSchema = agentRuntimeEnabledConfigSchema
  .extend({
    defaults: openCodePermissionRulesSchema.default(() => ({ rules: [] })),
    roleOverrides: z.partialRecord(agentRoleSchema, openCodePermissionRulesSchema).default({}),
  })
  .strict();
export type OpenCodeRuntimeConfig = z.infer<typeof openCodeRuntimeConfigSchema>;

/**
 * The session modes of Antigravity that decide what it approves without asking. `plan` is left
 * out, because it changes how the agent works, not what it may do. `bypass-permissions` is not a
 * native mode: the session runs in `auto`, and OpenDucktor approves each request that is left.
 */
export const ANTIGRAVITY_MODE_VALUES = [
  "default",
  "accept-edits",
  "auto",
  "bypass-permissions",
] as const;
const antigravityModeSchema = z.enum(ANTIGRAVITY_MODE_VALUES);
export type AntigravityMode = z.infer<typeof antigravityModeSchema>;

export const DEFAULT_ANTIGRAVITY_RUNTIME_POLICY = { mode: "auto" } as const;

const antigravityPolicyFieldsSchema = z
  .object({ mode: antigravityModeSchema.default(DEFAULT_ANTIGRAVITY_RUNTIME_POLICY.mode) })
  .strict();
export type AntigravityPolicyFields = z.infer<typeof antigravityPolicyFieldsSchema>;

const antigravityRoleOverrideSchema = z.object({ mode: antigravityModeSchema.optional() }).strict();
export type AntigravityRoleOverride = z.infer<typeof antigravityRoleOverrideSchema>;

const createDefaultAntigravityRuntimePolicy = (): AntigravityPolicyFields => ({
  ...DEFAULT_ANTIGRAVITY_RUNTIME_POLICY,
});

/** A runtime without a stored policy gets the default policy. */
export const antigravityRuntimeConfigSchema = agentRuntimeEnabledConfigSchema
  .extend({
    defaults: antigravityPolicyFieldsSchema.default(() => createDefaultAntigravityRuntimePolicy()),
    roleOverrides: z.partialRecord(agentRoleSchema, antigravityRoleOverrideSchema).default({}),
  })
  .strict();
export type AntigravityRuntimeConfig = z.infer<typeof antigravityRuntimeConfigSchema>;

/**
 * The mode setting of an Antigravity session: the override of its role, else the default. For a
 * read-only role, the mode decides only about commands and other tools: file edits stay refused.
 */
export const resolveAntigravitySessionMode = (
  config: Pick<AntigravityRuntimeConfig, "defaults" | "roleOverrides">,
  role: string | null,
): AntigravityMode => {
  const override = role ? config.roleOverrides[role] : undefined;
  return override?.mode ?? config.defaults.mode;
};

export type AgentRuntimeConfig =
  | AgentRuntimeEnabledConfig
  | CodexRuntimeConfig
  | ClaudeRuntimeConfig
  | OpenCodeRuntimeConfig
  | AntigravityRuntimeConfig;
export type AgentRuntimes = Record<string, AgentRuntimeConfig> & {
  opencode: OpenCodeRuntimeConfig;
  codex: CodexRuntimeConfig;
  claude: ClaudeRuntimeConfig;
  antigravity: AntigravityRuntimeConfig;
};

type DefaultAgentRuntimes = {
  opencode: OpenCodeRuntimeConfig;
  codex: CodexRuntimeConfig;
  claude: ClaudeRuntimeConfig;
  antigravity: AntigravityRuntimeConfig;
};

const createDefaultAgentRuntimes = (): DefaultAgentRuntimes => ({
  opencode: { enabled: false, executablePath: "", defaults: { rules: [] }, roleOverrides: {} },
  codex: {
    enabled: false,
    executablePath: "",
    defaults: createDefaultCodexRuntimePolicy(),
    roleOverrides: {},
  },
  claude: { enabled: false, executablePath: "", defaults: {}, roleOverrides: {} },
  antigravity: {
    enabled: false,
    executablePath: "",
    defaults: createDefaultAntigravityRuntimePolicy(),
    roleOverrides: {},
  },
});

export const DEFAULT_AGENT_RUNTIMES: AgentRuntimes = createDefaultAgentRuntimes();

/** True when a runtime is enabled and has a configured executable path. */
export const isRuntimeConfiguredAndEnabled = (
  agentRuntimes: AgentRuntimes,
  kind: RuntimeKind,
): boolean => {
  const runtime = agentRuntimes[kind];
  return runtime.enabled && runtime.executablePath.trim().length > 0;
};

/** The known runtimes that are enabled and have a configured executable path. */
export const configuredEnabledRuntimeKinds = (agentRuntimes: AgentRuntimes): RuntimeKind[] =>
  knownRuntimeKindValues.filter((kind) => isRuntimeConfiguredAndEnabled(agentRuntimes, kind));

export const agentRuntimesSchema = z
  .object({
    opencode: openCodeRuntimeConfigSchema.optional(),
    codex: codexRuntimeConfigSchema.optional(),
    claude: claudeRuntimeConfigSchema.optional(),
    antigravity: antigravityRuntimeConfigSchema.optional(),
  })
  .catchall(agentRuntimeEnabledConfigSchema)
  .transform((value): AgentRuntimes => ({
    ...value,
    opencode: value.opencode ?? {
      enabled: false,
      executablePath: "",
      defaults: { rules: [] },
      roleOverrides: {},
    },
    codex: value.codex ?? {
      enabled: false,
      executablePath: "",
      defaults: createDefaultCodexRuntimePolicy(),
      roleOverrides: {},
    },
    claude: value.claude ?? { enabled: false, executablePath: "", defaults: {}, roleOverrides: {} },
    antigravity: value.antigravity ?? {
      enabled: false,
      executablePath: "",
      defaults: createDefaultAntigravityRuntimePolicy(),
      roleOverrides: {},
    },
  }))
  .default(() => createDefaultAgentRuntimes());

export type CodexEffectivePolicy = CodexPolicyFields & {
  approvalsReviewerApplies: boolean;
  adjustmentReason?: string;
};

export const codexEffectivePolicySchema = z
  .object({
    sandboxMode: codexSandboxModeSchema,
    approvalPolicy: codexApprovalPolicySchema,
    approvalsReviewer: codexApprovalsReviewerSchema,
    commandNetworkAccess: z.boolean(),
    approvalsReviewerApplies: z.boolean(),
    adjustmentReason: z.string().trim().min(1).optional(),
  })
  .strict();

/** The Codex policy of a session, or the problem of a role sandbox that the role cannot use. */
export type CodexPolicyResolution =
  | { readonly ok: true; readonly policy: CodexEffectivePolicy }
  | { readonly ok: false; readonly problem: string };

/**
 * The Codex policy of a session. A role that writes to its workspace keeps workspace-write when it
 * inherits a read-only sandbox, and cannot use a read-only sandbox override. The workflow version of
 * the session decides the access of the role, so the check runs at each resolution.
 */
export const resolveCodexEffectivePolicy = (
  config: Pick<CodexRuntimeConfig, "defaults" | "roleOverrides">,
  role: string | null,
  roleWritesWorkspace: boolean,
): CodexPolicyResolution => {
  const override = role ? (config.roleOverrides[role] ?? {}) : {};
  if (role !== null && roleWritesWorkspace && override.sandboxMode === "read-only")
    return {
      ok: false,
      problem: `Codex ${role} role sandboxMode cannot be read-only, because this version of the role writes to the workspace. Change the Codex sandbox of the role to workspace-write or danger-full-access.`,
    };
  const inheritedSandboxMode = override.sandboxMode === undefined;
  const policy: CodexPolicyFields = {
    sandboxMode: override.sandboxMode ?? config.defaults.sandboxMode,
    approvalPolicy: override.approvalPolicy ?? config.defaults.approvalPolicy,
    approvalsReviewer: override.approvalsReviewer ?? config.defaults.approvalsReviewer,
    commandNetworkAccess: override.commandNetworkAccess ?? config.defaults.commandNetworkAccess,
  };

  const adjustmentReason =
    role !== null &&
    roleWritesWorkspace &&
    inheritedSandboxMode &&
    policy.sandboxMode === "read-only"
      ? `${role.charAt(0).toUpperCase()}${role.slice(1)} role requires workspace-write when sandboxMode is inherited from read-only.`
      : undefined;
  const sandboxMode = adjustmentReason ? "workspace-write" : policy.sandboxMode;

  const effectivePolicy: CodexEffectivePolicy = {
    ...policy,
    sandboxMode,
    approvalsReviewerApplies: policy.approvalPolicy !== "never",
    commandNetworkAccess:
      sandboxMode === "danger-full-access" ? false : policy.commandNetworkAccess,
  };

  if (adjustmentReason) {
    effectivePolicy.adjustmentReason = adjustmentReason;
  }

  return { ok: true, policy: effectivePolicy };
};

export const REUSABLE_PROMPT_ARGUMENTS_PLACEHOLDER = "$ARGUMENTS";
export const REUSABLE_PROMPT_TRIGGER_PATTERN = /^[a-zA-Z0-9._:-]+$/;

const reusablePromptNameSchema = trimmedRequiredString("Reusable prompt name").refine(
  (value) => REUSABLE_PROMPT_TRIGGER_PATTERN.test(value),
  "Reusable prompt name must contain only letters, digits, dots, underscores, colons, or dashes.",
);

export const reusablePromptSchema = z.object({
  id: trimmedRequiredString("Reusable prompt id"),
  name: reusablePromptNameSchema,
  description: z
    .string()
    .default("")
    .transform((value) => value.trim()),
  content: trimmedRequiredString("Reusable prompt content"),
});
export type ReusablePrompt = z.infer<typeof reusablePromptSchema>;

const checkReusablePrompts = (
  prompts: ReusablePrompt[],
  context: z.core.$RefinementCtx<ReusablePrompt[]>,
): void => {
  const seenIds = new Map<string, number>();
  const seenNames = new Map<string, number>();
  for (const [index, prompt] of prompts.entries()) {
    const firstIdIndex = seenIds.get(prompt.id);
    if (firstIdIndex !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate reusable prompt id: ${prompt.id}`,
        path: [index, "id"],
      });
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate reusable prompt id: ${prompt.id}`,
        path: [firstIdIndex, "id"],
      });
    } else {
      seenIds.set(prompt.id, index);
    }

    const name = prompt.name.toLowerCase();
    const firstIndex = seenNames.get(name);
    if (firstIndex !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate reusable prompt name: ${prompt.name}`,
        path: [index, "name"],
      });
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate reusable prompt name: ${prompt.name}`,
        path: [firstIndex, "name"],
      });
    } else {
      seenNames.set(name, index);
    }
  }
};

export const reusablePromptsSchema = z
  .array(reusablePromptSchema)
  .superRefine(checkReusablePrompts)
  .default([]);

const dedupeValues = <T>(values: readonly T[]) => [...new Set(values)];

export const softGuardrailsSchema = z.object({
  cpuHighWatermarkPercent: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(DEFAULT_SOFT_GUARDRAILS.cpuHighWatermarkPercent),
  minFreeMemoryMb: z.number().int().min(128).default(DEFAULT_SOFT_GUARDRAILS.minFreeMemoryMb),
  backoffSeconds: z.number().int().min(1).default(DEFAULT_SOFT_GUARDRAILS.backoffSeconds),
});
export type SoftGuardrails = z.infer<typeof softGuardrailsSchema>;

export const repoHooksSchema = z.object({
  beforeWorktreeRemoval: z.array(z.string()).default([]),
});
export type RepoHooks = z.infer<typeof repoHooksSchema>;

export const REPO_ACTION_ICON_VALUES = [
  "play",
  "test",
  "lint",
  "configure",
  "build",
  "debug",
] as const;
export const repoActionIconSchema = z.enum(REPO_ACTION_ICON_VALUES);
export type RepoActionIcon = z.infer<typeof repoActionIconSchema>;

/**
 * The lines that an action runs: each non-blank line that does not start with `#`. The lines share
 * one shell process, and a line runs only after the previous line succeeds. Comment lines are
 * skipped, because an interactive zsh runs `#` as a command.
 */
export const repoActionCommandLines = (command: string): string[] =>
  command
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

export const repoActionSchema = z.object({
  id: trimmedRequiredString("Action id"),
  icon: repoActionIconSchema,
  name: trimmedRequiredString("Action name"),
  command: trimmedRequiredString("Action command").refine(
    (command) => repoActionCommandLines(command).length > 0,
    "Add a command line. Lines that start with # are comments.",
  ),
  runOnWorktreeCreate: z.boolean(),
  waitBeforeAgentStart: z.boolean(),
});
export type RepoAction = z.infer<typeof repoActionSchema>;

/** Adds an issue for each duplicate ID and each wait without a run on worktree creation. */
const checkRepoActionItems = (
  items: readonly RepoAction[],
  context: z.RefinementCtx,
  path: readonly PropertyKey[],
): void => {
  const seenIds = new Set<string>();
  for (const [index, action] of items.entries()) {
    if (seenIds.has(action.id)) {
      context.addIssue({
        code: "custom",
        message: `Duplicate action id: ${action.id}`,
        path: [...path, index, "id"],
      });
    }
    seenIds.add(action.id);
    if (action.waitBeforeAgentStart && !action.runOnWorktreeCreate) {
      context.addIssue({
        code: "custom",
        message: `Action "${action.name}" can make the agent wait only when it runs on worktree creation.`,
        path: [...path, index, "waitBeforeAgentStart"],
      });
    }
  }
};

/** A list of actions with unique IDs, as the shared settings file keeps them. */
export const repoActionListSchema = z
  .array(repoActionSchema.strict())
  .superRefine((items, context) => {
    checkRepoActionItems(items, context, []);
  });

/**
 * The local actions of a repository. List order is the session menu order and the worktree-creation
 * run order. The default action is a local choice that can name an action of the shared settings
 * file, so this schema does not check it. `effectiveRepoActionsSchema` checks it.
 */
export const repoActionsSchema = z
  .object({
    items: z.array(repoActionSchema),
    defaultActionId: z.string().min(1).nullable(),
  })
  .superRefine((actions, context) => {
    checkRepoActionItems(actions.items, context, ["items"]);
  });
export type RepoActions = z.infer<typeof repoActionsSchema>;

const createEmptyRepoActions = (): RepoActions => ({ items: [], defaultActionId: null });

/** The actions that apply. The default action is one of them, or null when there is no action. */
export const effectiveRepoActionsSchema = repoActionsSchema.superRefine((actions, context) => {
  if (actions.items.length === 0) {
    if (actions.defaultActionId !== null) {
      context.addIssue({
        code: "custom",
        message: "A repository with no actions cannot have a default action.",
        path: ["defaultActionId"],
      });
    }
  } else if (!actions.items.some(({ id }) => id === actions.defaultActionId)) {
    context.addIssue({
      code: "custom",
      message: "The default action must be one of the repository actions.",
      path: ["defaultActionId"],
    });
  }
});

export const persistedRepoActionsSchema = repoActionsSchema
  .safeExtend({ items: z.array(repoActionSchema.strict()) })
  .strict();

const checkAgentModelDefaultSpeed = (
  value: { runtimeKind?: RuntimeKind | undefined; speed?: string | undefined },
  context: z.RefinementCtx,
): void => {
  if (value.speed === undefined) return;
  if (value.speed === "standard") {
    context.addIssue({
      code: "custom",
      path: ["speed"],
      message: 'Standard speed is represented by omitting "speed".',
    });
    return;
  }
  if (
    value.runtimeKind !== undefined &&
    RUNTIME_DESCRIPTORS_BY_KIND[value.runtimeKind].capabilities.speed.support === "none"
  ) {
    context.addIssue({
      code: "custom",
      path: ["speed"],
      message: `Runtime "${value.runtimeKind}" does not support model speed settings.`,
    });
  }
};

const agentModelDefaultBaseSchema = z.object({
  runtimeKind: runtimeKindSchema,
  runtimeProfileId: nullableToOptional(runtimeProfileIdSchema),
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  variant: nullableToOptional(z.string().min(1)),
  profileId: nullableToOptional(z.string().min(1)),
  speed: nullableToOptional(z.string().trim().min(1)),
});

export const agentModelDefaultSchema = agentModelDefaultBaseSchema.superRefine(
  checkAgentModelDefaultSpeed,
);
export type AgentModelDefault = z.infer<typeof agentModelDefaultSchema>;

/** The model that writes session titles and branch names for a workspace. It has no profile or speed. */
export const namingModelSchema = agentModelDefaultBaseSchema.omit({
  profileId: true,
  speed: true,
});
export type NamingModel = z.infer<typeof namingModelSchema>;

/** A null value clears the default of a role. */
const roleRecordSchema = <T extends z.ZodTypeAny>(value: T) =>
  z
    .partialRecord(agentRoleSchema, value.nullable())
    .transform((record): Partial<Record<string, z.output<T>>> =>
      Object.fromEntries(
        Object.entries(record).flatMap(([role, entry]) =>
          entry === null || entry === undefined ? [] : [[role, entry] as const],
        ),
      ),
    );

/** Keyed by role ID. The host checks the IDs against the workflow. */
export const repoAgentDefaultsSchema = roleRecordSchema(agentModelDefaultSchema);
export type RepoAgentDefaults = z.infer<typeof repoAgentDefaultsSchema>;

export const persistedAgentModelDefaultSchema = agentModelDefaultBaseSchema
  .strict()
  .superRefine(checkAgentModelDefaultSpeed);
const persistedRepoAgentDefaultsSchema = roleRecordSchema(persistedAgentModelDefaultSchema);

export const persistedPromptOverridesSchema = z
  .record(z.string(), agentPromptOverrideSchema.strict())
  .pipe(repoPromptOverridesSchema.removeDefault());

const persistedGitProviderSchema = gitProviderConfigSchema.safeExtend({
  repository: z.preprocess(
    (value) => (value === null ? undefined : value),
    z
      .union([
        azureDevOpsRepositorySchema,
        gitlabRepositorySchema,
        githubGitProviderRepositorySchema.strict(),
      ])
      .optional(),
  ),
});
const persistedRepoGitConfigSchema = repoGitConfigSchema.safeExtend({
  provider: persistedGitProviderSchema.optional(),
});

export const workspaceNameSchema = trimmedRequiredString("Workspace name");

/**
 * The checkout of a workspace on its runner: the folder of the repository and the worktree folder
 * override of that runner.
 */
export const repoCheckoutConfigSchema = z.object({
  runnerId: runnerIdSchema,
  repoPath: trimmedRequiredString("Repository path"),
  worktreeBasePath: nullableToOptional(z.string().min(1)),
});
export type RepoCheckoutConfig = z.infer<typeof repoCheckoutConfigSchema>;

/** Problems of a copy path that a path check can find without the file system. */
export const copyPathProblem = (value: string): string | null => {
  if (value.trim() !== value || value.length === 0) return "Use a path without spaces at its ends.";
  if (value.startsWith("/") || value.startsWith("\\") || /^[a-zA-Z]:/u.test(value))
    return "Use a path relative to the repository root.";
  const segments = value.split(/[\\/]/u);
  if (segments.some((segment) => segment === ".."))
    return "Use a path inside the repository. Remove the .. segments.";
  if (segments.some((segment) => segment.toLowerCase() === ".git"))
    return "Git metadata cannot be copied. Remove the .git path.";
  if (segments.every((segment) => segment === "" || segment === "."))
    return "Name a file or folder inside the repository.";
  return null;
};

export const sharedCopyPathSchema = z.string().superRefine((value, context) => {
  const problem = copyPathProblem(value);
  if (problem !== null) context.addIssue({ code: "custom", message: problem });
});

const workspaceVariableName = runtimeProfileVariableNameSchema.refine(
  (name) =>
    name !== "__proto__" &&
    !/^(?:ODT_|OPENDUCKTOR_|OPENCODE_|CODEX_|CLAUDE_|CLAUDECODE$|ANTIGRAVITY_|GEMINI_|NODE_OPTIONS$|ELECTRON_|BUN_OPTIONS$)/iu.test(
      name,
    ),
  "OpenDucktor and runtime control variables cannot be workspace settings.",
);
const workspaceVariableValue = z
  .string()
  .refine((value) => !value.includes("\0"), "Remove the null byte from the variable value.");
export const workspaceEnvironmentSchema = z.record(workspaceVariableName, workspaceVariableValue);

export const machineValuesSchema = z.strictObject({
  actions: repoActionListSchema.optional(),
  environment: workspaceEnvironmentSchema.optional(),
  beforeWorktreeRemoval: z.array(z.string().trim().min(1)).optional(),
  worktreeCopyPaths: z.array(z.string()).optional(),
});
export type MachineValues = z.infer<typeof machineValuesSchema>;

const actionEditSchema = z.discriminatedUnion("type", [
  z.strictObject({
    id: z.string().min(1),
    type: z.literal("set"),
    value: repoActionSchema.strict(),
  }),
  z.strictObject({ id: z.string().min(1), type: z.literal("clear") }),
]);
const clearSchema = z.strictObject({ type: z.literal("clear") });
/**
 * Edits of the values that an upgrade kept on the original checkout, `LocalCheckoutValues`. No edit
 * adds such a value.
 */
const localCheckoutEditsSchema = z.strictObject({
  /** The IDs of the actions that stay, in their new order. */
  actions: z
    .array(z.string().min(1))
    .refine((ids) => new Set(ids).size === ids.length, "Use each action ID once.")
    .optional(),
  beforeWorktreeRemoval: clearSchema.optional(),
  worktreeCopyPaths: clearSchema.optional(),
});
export const machineEditsSchema = z.strictObject({
  actions: z
    .array(actionEditSchema)
    .refine(
      (edits) =>
        new Set(edits.map((edit) => edit.id)).size === edits.length &&
        edits.every((edit) => edit.type === "clear" || edit.id === edit.value.id),
      "Use each action ID once and match the action ID to its edit.",
    )
    .optional(),
  environment: z.record(workspaceVariableName, setOrClearSchema(workspaceVariableValue)).optional(),
  beforeWorktreeRemoval: setOrClearSchema(z.array(z.string().trim().min(1))).optional(),
  worktreeCopyPaths: setOrClearSchema(z.array(sharedCopyPathSchema)).optional(),
  local: localCheckoutEditsSchema.optional(),
});
export type MachineEdits = z.infer<typeof machineEditsSchema>;

export const localCheckoutValuesSchema = z.strictObject({
  actions: z
    .array(
      z.strictObject({
        position: z.number().int().nonnegative(),
        action: repoActionSchema.strict(),
      }),
    )
    .optional(),
  defaultActionId: z.string().min(1).optional(),
  beforeWorktreeRemoval: z.array(z.string()).optional(),
  worktreeCopyPaths: z.array(z.string()).optional(),
});
export type LocalCheckoutValues = z.infer<typeof localCheckoutValuesSchema>;

const repoConfigFields = {
  workspaceId: workspaceIdSchema,
  workspaceName: workspaceNameSchema,
  abbreviation: nullableToOptional(workspaceAbbreviationSchema),
  tileColor: nullableToOptional(workspaceTileColorSchema),
  defaultModel: nullableToOptional(agentModelDefaultSchema),
  namingModel: nullableToOptional(namingModelSchema),
  branchPrefix: z.string().min(1).default(DEFAULT_BRANCH_PREFIX),
  defaultTargetBranch: gitTargetBranchSchema,
  git: repoGitConfigSchema.default({}),
  hooks: repoHooksSchema.default({ beforeWorktreeRemoval: [] }),
  actions: repoActionsSchema.default(createEmptyRepoActions),
  worktreeCopyPaths: z.array(z.string()).default([]),
  promptOverrides: repoPromptOverridesSchema.default({}),
  promptAppends: repoPromptAppendsSchema,
  agentDefaults: repoAgentDefaultsSchema.default({}),
  /** The shared setting keys that use the local value instead of the shared file. */
  sharedSettingOverrides: sharedSettingOverridesSchema,
  agentStudioState: workspaceAgentStudioStateSchema,
  closed: z.boolean().optional(),
  removal: workspaceRemovalRecordSchema.optional(),
};

export const repoConfigSchema = z.object({
  ...repoConfigFields,
  checkouts: checkoutBindingsSchema(repoCheckoutConfigSchema.omit({ runnerId: true })),
  environment: workspaceEnvironmentSchema.default({}),
});
export type RepoConfig = z.infer<typeof repoConfigSchema>;

/** A workspace of `config.json` versions 2 to 4, before each runner kept its own checkouts. */
const persistedRepoConfigSchema = z
  .object({
    ...repoConfigFields,
    repoPath: trimmedRequiredString("Repository path"),
    worktreeBasePath: nullableToOptional(z.string().min(1)),
  })
  .safeExtend({
    defaultModel: nullableToOptional(persistedAgentModelDefaultSchema),
    namingModel: nullableToOptional(namingModelSchema.strict()),
    defaultTargetBranch: gitTargetBranchSchema.strict(),
    git: persistedRepoGitConfigSchema.default({}),
    hooks: repoHooksSchema.strict().default({ beforeWorktreeRemoval: [] }),
    actions: persistedRepoActionsSchema.default(createEmptyRepoActions),
    promptOverrides: persistedPromptOverridesSchema.default({}),
    agentDefaults: persistedRepoAgentDefaultsSchema.default({}),
    agentStudioState: workspaceAgentStudioStateSchema
      .removeDefault()
      .safeExtend({ activeTask: workspaceAgentStudioActiveTaskSchema.strict().optional() })
      .strict()
      .default({ openTaskIds: [] }),
    removal: workspaceRemovalRecordSchema
      .safeExtend({ pendingWorktreePath: z.string().nullable().default(null) })
      .strict()
      .optional(),
  })
  .strict();

export const settingsRepoConfigSchema = repoConfigSchema.omit({
  agentStudioState: true,
  closed: true,
  removal: true,
});
export type SettingsRepoConfig = z.infer<typeof settingsRepoConfigSchema>;

export const chatSettingsSchema = z.object({
  steerMessagesByDefault: z.boolean().default(DEFAULT_CHAT_SETTINGS.steerMessagesByDefault),
  showThinkingMessages: z.boolean().default(DEFAULT_CHAT_SETTINGS.showThinkingMessages),
  groupToolCalls: z.boolean().default(DEFAULT_CHAT_SETTINGS.groupToolCalls),
  collapseFinishedToolCalls: z.boolean().default(DEFAULT_CHAT_SETTINGS.collapseFinishedToolCalls),
  expandFileDiffsByDefault: z.boolean().default(DEFAULT_CHAT_SETTINGS.expandFileDiffsByDefault),
  diffStyle: z.enum(CHAT_DIFF_STYLE_VALUES).default(DEFAULT_CHAT_SETTINGS.diffStyle),
  diffIndicators: z.enum(CHAT_DIFF_INDICATOR_VALUES).default(DEFAULT_CHAT_SETTINGS.diffIndicators),
  diffHeight: z.enum(CHAT_DIFF_HEIGHT_VALUES).default(DEFAULT_CHAT_SETTINGS.diffHeight),
  lineOverflow: z.enum(CHAT_LINE_OVERFLOW_VALUES).default(DEFAULT_CHAT_SETTINGS.lineOverflow),
  hunkSeparators: z.enum(CHAT_HUNK_SEPARATOR_VALUES).default(DEFAULT_CHAT_SETTINGS.hunkSeparators),
  showConversationMinimap: z.boolean().default(DEFAULT_CHAT_SETTINGS.showConversationMinimap),
  /** The host resumes a session after the reported reset of a usage limit. */
  autoResumeAfterUsageLimits: z.boolean().default(DEFAULT_CHAT_SETTINGS.autoResumeAfterUsageLimits),
  /** An empty composer shows the predicted next prompt of a supported runtime after a turn. */
  composerPredictions: z.boolean().default(DEFAULT_CHAT_SETTINGS.composerPredictions),
});
export type ChatSettings = z.infer<typeof chatSettingsSchema>;
export type ChatDiffStyle = z.infer<typeof chatSettingsSchema>["diffStyle"];
export type ChatDiffIndicators = z.infer<typeof chatSettingsSchema>["diffIndicators"];
export type ChatDiffHeight = z.infer<typeof chatSettingsSchema>["diffHeight"];
export type ChatLineOverflow = z.infer<typeof chatSettingsSchema>["lineOverflow"];
export type ChatHunkSeparators = z.infer<typeof chatSettingsSchema>["hunkSeparators"];

export const generalSettingsSchema = z.object({
  openAgentStudioTabOnBackgroundSessionStart: z
    .boolean()
    .default(DEFAULT_GENERAL_SETTINGS.openAgentStudioTabOnBackgroundSessionStart),
});
export type GeneralSettings = z.infer<typeof generalSettingsSchema>;

export const horizontalScrollbarVisibilitySchema = z.enum(HORIZONTAL_SCROLLBAR_VISIBILITY_VALUES);
export type HorizontalScrollbarVisibility = z.infer<typeof horizontalScrollbarVisibilitySchema>;

export const sidebarSessionGroupingSchema = z.enum(SIDEBAR_SESSION_GROUPING_VALUES);
export type SidebarSessionGrouping = z.infer<typeof sidebarSessionGroupingSchema>;

export const appPlatformSchema = z.enum(APP_PLATFORM_VALUES);
export type AppPlatform = z.infer<typeof appPlatformSchema>;

export const appearanceSettingsSchema = z.object({
  horizontalScrollbarVisibility: horizontalScrollbarVisibilitySchema.default(
    DEFAULT_APPEARANCE_SETTINGS.horizontalScrollbarVisibility,
  ),
  sidebarSessionGrouping: sidebarSessionGroupingSchema.default(
    DEFAULT_APPEARANCE_SETTINGS.sidebarSessionGrouping,
  ),
});
export type AppearanceSettings = z.infer<typeof appearanceSettingsSchema>;

export const resolveHorizontalScrollbarVisibility = (
  visibility: HorizontalScrollbarVisibility,
  platform?: AppPlatform | null,
): Exclude<HorizontalScrollbarVisibility, "system"> => {
  if (visibility === "show" || visibility === "hide") {
    return visibility;
  }

  if (platform === null || platform === undefined) {
    throw new Error(
      "A supported app platform is required to resolve System default horizontal scrollbar visibility.",
    );
  }

  // Keep runtime validation for JavaScript callers and unsafe casts crossing the package boundary.
  const parsedPlatform = appPlatformSchema.safeParse(platform);
  if (!parsedPlatform.success) {
    throw new Error(`Unsupported app platform for horizontal scrollbar visibility: ${platform}`);
  }

  return parsedPlatform.data === "darwin" ? "hide" : "show";
};

export const kanbanSettingsSchema = z.object({
  doneVisibleDays: z.number().int().min(0).default(DEFAULT_KANBAN_SETTINGS.doneVisibleDays),
  emptyColumnDisplay: z
    .enum(KANBAN_EMPTY_COLUMN_DISPLAY_VALUES)
    .default(DEFAULT_KANBAN_SETTINGS.emptyColumnDisplay),
  taskCardView: z.enum(KANBAN_TASK_CARD_VIEW_VALUES).default(DEFAULT_KANBAN_SETTINGS.taskCardView),
});
export const kanbanEmptyColumnDisplaySchema = z.enum(KANBAN_EMPTY_COLUMN_DISPLAY_VALUES);
export const kanbanTaskCardViewSchema = z.enum(KANBAN_TASK_CARD_VIEW_VALUES);
export type KanbanEmptyColumnDisplay = z.infer<typeof kanbanEmptyColumnDisplaySchema>;
export type KanbanTaskCardView = z.infer<typeof kanbanTaskCardViewSchema>;
export type KanbanSettings = z.infer<typeof kanbanSettingsSchema>;

/** A signal of the workflow. The host checks it against the workflow. */
export const autopilotEventIdSchema = workflowIdSchema;

/** An automation of the workflow. The host checks it against the workflow. */
export const autopilotActionIdSchema = workflowIdSchema;

export const autopilotRuleSchema = z.object({
  workflowId: workflowIdSchema,
  eventId: autopilotEventIdSchema,
  actionIds: z.array(autopilotActionIdSchema).default([]).transform(dedupeValues),
});
export type AutopilotRule = z.infer<typeof autopilotRuleSchema>;

/** The identity of an Autopilot rule: one workflow event has at most one rule. */
export const autopilotRuleKey = (workflowId: string, eventId: string): string =>
  JSON.stringify([workflowId, eventId]);

/** Merges the rules of one event. The host orders and completes the rules from the workflow. */
const normalizeAutopilotSettings = (value: {
  alwaysStartQaReviewsFresh: boolean;
  rules: AutopilotRule[];
}) => {
  const rulesByEvent = new Map<string, AutopilotRule>();
  for (const rule of value.rules) {
    const key = autopilotRuleKey(rule.workflowId, rule.eventId);
    const existing = rulesByEvent.get(key);
    rulesByEvent.set(key, {
      workflowId: rule.workflowId,
      eventId: rule.eventId,
      actionIds: dedupeValues([...(existing?.actionIds ?? []), ...rule.actionIds]),
    });
  }

  return {
    alwaysStartQaReviewsFresh: value.alwaysStartQaReviewsFresh,
    rules: [...rulesByEvent.values()],
  };
};

const autopilotSettingsInputSchema = z.object({
  alwaysStartQaReviewsFresh: z.boolean().default(false),
  rules: z.array(autopilotRuleSchema).default([]),
});

export const autopilotSettingsSchema = autopilotSettingsInputSchema.transform(
  normalizeAutopilotSettings,
);
export type AutopilotSettings = z.infer<typeof autopilotSettingsSchema>;

const persistedAutopilotSettingsSchema = autopilotSettingsInputSchema
  .safeExtend({ rules: z.array(autopilotRuleSchema.strict()).default([]) })
  .strict()
  .transform(normalizeAutopilotSettings);

export const createDefaultAutopilotSettings = (): AutopilotSettings =>
  normalizeAutopilotSettings({ alwaysStartQaReviewsFresh: false, rules: [] });

const themeValueSchema = z.enum(["light", "dark", "midnight"]);
// An older client reads a theme of a newer host as the system theme, so a new theme breaks no client.
const themePreferenceValueSchema = z
  .enum(THEME_PREFERENCE_VALUES)
  .register(wireFallbacks, { fallback: DEFAULT_THEME_PREFERENCE });

export const themePreferenceSchema = themePreferenceValueSchema.default(DEFAULT_THEME_PREFERENCE);
export type ThemePreference = z.infer<typeof themePreferenceValueSchema>;
export type Theme = z.infer<typeof themeValueSchema>;

/** The light or dark look of a theme. Midnight is a dark theme. */
export const themeAppearance = (theme: Theme): "light" | "dark" =>
  theme === "light" ? "light" : "dark";

const persistedAgentRuntimesV2Schema = z
  .object({
    opencode: persistedAgentRuntimeEnabledConfigV2Schema.optional(),
    codex: persistedCodexRuntimeConfigV2Schema.optional(),
    claude: persistedAgentRuntimeEnabledConfigV2Schema.optional(),
  })
  .catchall(persistedAgentRuntimeEnabledConfigV2Schema)
  .transform((value) => ({
    ...value,
    opencode: value.opencode ?? { enabled: true },
    codex: value.codex ?? {
      enabled: false,
      defaults: createDefaultCodexRuntimePolicy(),
      roleOverrides: {},
    },
    claude: value.claude ?? { enabled: false },
  }))
  .default(() => ({
    opencode: { enabled: true },
    codex: {
      enabled: false,
      defaults: createDefaultCodexRuntimePolicy(),
      roleOverrides: {},
    },
    claude: { enabled: false },
  }));

const agentModelFavoriteObjectSchema = z
  .object({
    runnerId: runnerIdSchema,
    runtimeKind: runtimeKindSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    providerId: trimmedRequiredString("Favorite provider id"),
    modelId: trimmedRequiredString("Favorite model id"),
  })
  .strict();

/** Startup can check old favorites before the attached databases establish their owner. */
export const unqualifiedModelFavoriteSchema = agentModelFavoriteObjectSchema.partial({
  runnerId: true,
});
export type AgentModelFavorite = z.infer<typeof agentModelFavoriteObjectSchema>;

export const agentModelFavoriteSchema = agentModelFavoriteObjectSchema
  .superRefine((favorite, context) => {
    if (
      favorite.runtimeProfileId !== undefined &&
      isMismatchedDefaultRuntimeProfileId(favorite.runtimeKind, favorite.runtimeProfileId)
    ) {
      context.addIssue({
        code: "custom",
        path: ["runtimeProfileId"],
        message: `Runtime profile "${favorite.runtimeProfileId}" does not match runtime "${favorite.runtimeKind}".`,
      });
    }
  })
  .transform((favorite): AgentModelFavorite => {
    if (
      favorite.runtimeProfileId === undefined ||
      !isDefaultRuntimeProfileId(favorite.runtimeKind, favorite.runtimeProfileId)
    ) {
      return favorite;
    }
    const { runtimeProfileId: _defaultProfileId, ...canonical } = favorite;
    return canonical;
  });

export type ModelProfileRef = Omit<AgentModelFavorite, "runnerId">;
export const modelProfileKey = (model: ModelProfileRef): string => {
  const profileId = resolveRuntimeProfileId(model.runtimeKind, model.runtimeProfileId);
  return `${model.runtimeKind}\u0000${profileId}\u0000${model.providerId}\u0000${model.modelId}`;
};

export const agentModelFavoriteKey = (favorite: AgentModelFavorite): string =>
  `${favorite.runnerId}\u0000${modelProfileKey(favorite)}`;

export const isSameAgentModelFavorite = (
  left: AgentModelFavorite | null,
  right: AgentModelFavorite | null,
): boolean =>
  left && right
    ? left.runnerId === right.runnerId && modelProfileKey(left) === modelProfileKey(right)
    : left === right;

export const agentModelFavoriteEditSchema = z.strictObject({
  target: agentModelFavoriteSchema,
  favorite: z.boolean(),
});
export type AgentModelFavoriteEdit = z.infer<typeof agentModelFavoriteEditSchema>;

export const agentModelFavoritesSchema = z
  .array(agentModelFavoriteSchema)
  .transform((favorites) => {
    const seen = new Set<string>();
    return favorites.filter((favorite) => {
      const key = agentModelFavoriteKey(favorite);
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  })
  .default([]);

export const systemSettingsSchema = z.object({
  preferredOpenInToolId: systemOpenInToolIdSchema.optional(),
});
export type SystemSettings = z.infer<typeof systemSettingsSchema>;

const globalConfigSharedFields = {
  // Validate shortcut assignments independently so a bad assignment can be reset in Settings.
  keyboardShortcuts: z.json().optional(),
  system: systemSettingsSchema.default({}),
  customAgentRoles: z
    .array(customAgentRoleSchema)
    .superRefine((roles, context) => {
      const ids = new Set<string>();
      const names = new Set<string>();
      for (const [index, role] of roles.entries()) {
        const name = role.name.toLowerCase();
        if (ids.has(role.id) || names.has(name)) {
          context.addIssue({
            code: "custom",
            path: [index],
            message: "Custom Agent Role IDs and names must be unique.",
          });
        }
        ids.add(role.id);
        names.add(name);
      }
    })
    .default([]),
  activeWorkspace: workspaceIdSchema.optional(),
  theme: themePreferenceSchema,
  git: globalGitConfigSchema.default(DEFAULT_GLOBAL_GIT_CONFIG),
  general: generalSettingsSchema.default(DEFAULT_GENERAL_SETTINGS),
  appearance: appearanceSettingsSchema.default(DEFAULT_APPEARANCE_SETTINGS),
  chat: chatSettingsSchema.default(DEFAULT_CHAT_SETTINGS),
  reusablePrompts: reusablePromptsSchema.default(() => [...DEFAULT_REUSABLE_PROMPTS]),
  kanban: kanbanSettingsSchema.default(DEFAULT_KANBAN_SETTINGS),
  autopilot: autopilotSettingsSchema.default(() => createDefaultAutopilotSettings()),
  notifications: notificationSettingsSchema.default(() => createDefaultNotificationSettings()),
  agentRuntimes: agentRuntimesSchema,
  runtimeProfiles: z.array(runtimeProfileSettingsSchema).optional(),
  usageSources: z.array(usageSourceSchema).optional(),
  agentModelFavorites: agentModelFavoritesSchema,
  workspaces: z.record(workspaceIdSchema, repoConfigSchema).default({}),
  globalPromptOverrides: repoPromptOverridesSchema.default({}),
  globalPromptAppends: repoPromptAppendsSchema,
  workspaceOrder: z.array(workspaceIdSchema).default([]),
  recentWorkspaces: z.array(workspaceIdSchema).default([]),
  /** Not read. Older releases saved a host ID here; the approval store now owns the host identity. */
  hostId: z.string().uuid().optional(),
  remoteAccess: remoteAccessSettingsSchema.default(DEFAULT_REMOTE_ACCESS_SETTINGS),
};

const persistedGlobalConfigFields = {
  ...globalConfigSharedFields,
  system: systemSettingsSchema.strict().default({}),
  git: globalGitConfigSchema.strict().default(DEFAULT_GLOBAL_GIT_CONFIG),
  general: generalSettingsSchema.strict().default(DEFAULT_GENERAL_SETTINGS),
  appearance: appearanceSettingsSchema.strict().default(DEFAULT_APPEARANCE_SETTINGS),
  chat: chatSettingsSchema.strict().default(DEFAULT_CHAT_SETTINGS),
  reusablePrompts: z
    .array(reusablePromptSchema.strict())
    .superRefine(checkReusablePrompts)
    .default(() => [...DEFAULT_REUSABLE_PROMPTS]),
  kanban: kanbanSettingsSchema.strict().default(DEFAULT_KANBAN_SETTINGS),
  autopilot: persistedAutopilotSettingsSchema.default(() => createDefaultAutopilotSettings()),
  globalPromptOverrides: persistedPromptOverridesSchema.default({}),
};

const persistedWorkspacesSchema = z
  .record(workspaceIdSchema, persistedRepoConfigSchema)
  .default({});

export const persistedGlobalConfigV2Schema = z.strictObject({
  version: z.literal(2),
  ...persistedGlobalConfigFields,
  workspaces: persistedWorkspacesSchema,
  agentRuntimes: persistedAgentRuntimesV2Schema,
});
export type PersistedGlobalConfigV2 = z.infer<typeof persistedGlobalConfigV2Schema>;

export const persistedGlobalConfigV3Schema = z.strictObject({
  version: z.literal(3),
  ...persistedGlobalConfigFields,
  workspaces: persistedWorkspacesSchema,
  agentRuntimes: agentRuntimesSchema,
});
export type PersistedGlobalConfigV3 = z.infer<typeof persistedGlobalConfigV3Schema>;

export const globalConfigSchema = z.object({
  version: z.literal(4),
  ...globalConfigSharedFields,
  agentRuntimes: agentRuntimesSchema,
});
export const persistedGlobalConfigV4Schema = globalConfigSchema
  .extend({ ...persistedGlobalConfigFields, workspaces: persistedWorkspacesSchema })
  .strict();
/** Settings of `config.json` version 4, before each runner kept its own checkouts. */
export type PersistedGlobalConfigV4 = z.infer<typeof persistedGlobalConfigV4Schema>;
type ParsedGlobalConfig = z.infer<typeof globalConfigSchema>;
export type GlobalConfig = ParsedGlobalConfig;

/**
 * The global settings that each host keeps as personal preferences in its own `config.json`.
 * The host database keeps all other settings, which all hosts share.
 */
export const HOST_PREFERENCE_FIELDS = {
  keyboardShortcuts: true,
  theme: true,
  system: true,
  general: true,
  appearance: true,
  chat: true,
  kanban: true,
  reusablePrompts: true,
  agentModelFavorites: true,
  notifications: true,
  activeWorkspace: true,
  workspaceOrder: true,
  recentWorkspaces: true,
} as const satisfies Partial<Record<keyof GlobalConfig, true>>;

export const settingsSnapshotSchema = z.object({
  system: systemSettingsSchema.default({}),
  customAgentRoles: globalConfigSharedFields.customAgentRoles,
  theme: themePreferenceValueSchema,
  git: globalGitConfigSchema.default(DEFAULT_GLOBAL_GIT_CONFIG),
  general: generalSettingsSchema.default(DEFAULT_GENERAL_SETTINGS),
  appearance: appearanceSettingsSchema.default(DEFAULT_APPEARANCE_SETTINGS),
  chat: chatSettingsSchema.default(DEFAULT_CHAT_SETTINGS),
  reusablePrompts: reusablePromptsSchema.default(() => [...DEFAULT_REUSABLE_PROMPTS]),
  kanban: kanbanSettingsSchema.default(DEFAULT_KANBAN_SETTINGS),
  autopilot: autopilotSettingsSchema.default(() => createDefaultAutopilotSettings()),
  notifications: notificationSettingsSchema.default(() => createDefaultNotificationSettings()),
  agentRuntimes: agentRuntimesSchema,
  runtimeProfiles: z.array(runtimeProfileSettingsSchema).optional(),
  usageSources: z.array(usageSourceSchema).optional(),
  agentModelFavorites: agentModelFavoritesSchema,
  workspaces: z.record(workspaceIdSchema, settingsRepoConfigSchema).default({}),
  globalPromptOverrides: repoPromptOverridesSchema.default({}),
  globalPromptAppends: repoPromptAppendsSchema,
});
type ParsedSettingsSnapshot = z.infer<typeof settingsSnapshotSchema>;
export type SettingsSnapshot = ParsedSettingsSnapshot;

// The patch schema below defines these fields with keyed edits or a nested model patch.
const workspaceEditableFieldsSchema = settingsRepoConfigSchema.omit({
  workspaceId: true,
  checkouts: true,
  environment: true,
  defaultModel: true,
  namingModel: true,
  promptOverrides: true,
  promptAppends: true,
  agentDefaults: true,
});
export const promptOverridePatchSchema = settingsFieldsPatchSchema(agentPromptOverrideSchema);
export const promptOverrideEditsSchema = keyedSettingsEditsSchema(
  agentPromptOverrideSchema.strict(),
  promptOverridePatchSchema,
);
export const promptAppendPatchSchema = settingsFieldsPatchSchema(agentPromptAppendSchema);
export const promptAppendEditsSchema = keyedSettingsEditsSchema(
  agentPromptAppendSchema.strict(),
  promptAppendPatchSchema,
);
export const codexRolePatchSchema = settingsFieldsPatchSchema(codexRoleOverrideSchema);
export const claudePolicyPatchSchema = settingsFieldsPatchSchema(claudePolicyFieldsSchema);
export const openCodePolicyPatchSchema = settingsFieldsPatchSchema(openCodePermissionRulesSchema);
const antigravityRolePatchSchema = settingsFieldsPatchSchema(antigravityRoleOverrideSchema);
const agentRuntimeFieldsPatchSchema = settingsFieldsPatchSchema(agentRuntimeEnabledConfigSchema);
const agentRuntimesPatchSchema = z
  .object({
    opencode: z
      .strictObject({
        ...agentRuntimeFieldsPatchSchema.shape,
        defaults: openCodePolicyPatchSchema.optional(),
        roleOverrides: keyedSettingsEditsSchema(
          openCodePermissionRulesSchema,
          openCodePolicyPatchSchema,
        ).optional(),
      })
      .optional(),
    codex: z
      .strictObject({
        ...agentRuntimeFieldsPatchSchema.shape,
        defaults: settingsFieldsPatchSchema(codexPolicyFieldsSchema).optional(),
        roleOverrides: keyedSettingsEditsSchema(
          codexRoleOverrideSchema,
          codexRolePatchSchema,
        ).optional(),
      })
      .optional(),
    claude: z
      .strictObject({
        ...agentRuntimeFieldsPatchSchema.shape,
        defaults: claudePolicyPatchSchema.optional(),
        roleOverrides: keyedSettingsEditsSchema(
          claudePolicyFieldsSchema,
          claudePolicyPatchSchema,
        ).optional(),
      })
      .optional(),
    antigravity: z
      .strictObject({
        ...agentRuntimeFieldsPatchSchema.shape,
        defaults: settingsFieldsPatchSchema(antigravityPolicyFieldsSchema).optional(),
        roleOverrides: keyedSettingsEditsSchema(
          antigravityRoleOverrideSchema,
          antigravityRolePatchSchema,
        ).optional(),
      })
      .optional(),
  })
  .catchall(agentRuntimeFieldsPatchSchema);

const modelDefaultPatchBaseSchema = z.strictObject({
  ...settingsFieldsPatchSchema(
    agentModelDefaultBaseSchema.omit({ variant: true, profileId: true, speed: true }),
  ).shape,
  variant: setOrClearSchema(z.string().min(1)).optional(),
  profileId: setOrClearSchema(z.string().min(1)).optional(),
  speed: setOrClearSchema(z.string().trim().min(1)).optional(),
});
export const modelDefaultPatchSchema = modelDefaultPatchBaseSchema.superRefine((patch, context) => {
  if (patch.speed?.type !== "set") return;
  checkAgentModelDefaultSpeed(
    { runtimeKind: patch.runtimeKind, speed: patch.speed.value },
    context,
  );
});
/**
 * The edits of the checkout of a workspace on its runner. `expectedRepoPath` is the folder that
 * the edit started from. A save fails when the checkout points to another folder now.
 */
export const workspaceCheckoutPatchSchema = z.strictObject({
  runnerId: runnerIdSchema,
  expectedRepoPath: trimmedRequiredString("Expected repository path"),
  overrides: machineEditsSchema.optional(),
  repoPath: trimmedRequiredString("Repository path").optional(),
  worktreeBasePath: setOrClearSchema(z.string().min(1)).optional(),
});
export type WorkspaceCheckoutPatch = z.infer<typeof workspaceCheckoutPatchSchema>;

export const workspaceSettingsPatchSchema = z.strictObject({
  checkout: workspaceCheckoutPatchSchema.optional(),
  environment: machineEditsSchema.shape.environment,
  ...settingsFieldsPatchSchema(workspaceEditableFieldsSchema).shape,
  actions: repoActionsSchema.optional(),
  /** The default action alone. It can name an action of a runner or of the shared file. */
  defaultActionId: z.string().min(1).optional(),
  defaultModel: setOrClearSchema(modelDefaultPatchSchema).optional(),
  namingModel: setOrClearSchema(
    modelDefaultPatchBaseSchema.omit({ profileId: true, speed: true }),
  ).optional(),
  promptOverrides: promptOverrideEditsSchema.optional(),
  promptAppends: promptAppendEditsSchema.optional(),
  agentDefaults: keyedSettingsEditsSchema(
    agentModelDefaultSchema,
    modelDefaultPatchSchema,
  ).optional(),
});
export type WorkspaceSettingsPatch = z.infer<typeof workspaceSettingsPatchSchema>;

export const globalSettingsPatchSchema = z.strictObject({
  system: settingsFieldsPatchSchema(systemSettingsSchema).optional(),
  git: settingsFieldsPatchSchema(globalGitConfigSchema).optional(),
  general: settingsFieldsPatchSchema(generalSettingsSchema).optional(),
  appearance: settingsFieldsPatchSchema(appearanceSettingsSchema).optional(),
  chat: settingsFieldsPatchSchema(chatSettingsSchema).optional(),
  reusablePrompts: reusablePromptsSchema.removeDefault().optional(),
  kanban: settingsFieldsPatchSchema(kanbanSettingsSchema).optional(),
  notifications: settingsFieldsPatchSchema(notificationSettingsSchema.removeDefault()).optional(),
  agentRuntimes: agentRuntimesPatchSchema.optional(),
  runtimeProfiles: runtimeProfilesPatchSchema.optional(),
  globalPromptOverrides: promptOverrideEditsSchema.optional(),
  globalPromptAppends: promptAppendEditsSchema.optional(),
});
type KnownRuntimePatches = Pick<
  z.infer<typeof agentRuntimesPatchSchema>,
  "opencode" | "codex" | "claude"
>;
export type AgentRuntimesPatch = KnownRuntimePatches &
  Record<
    string,
    z.infer<typeof agentRuntimeFieldsPatchSchema> | KnownRuntimePatches[keyof KnownRuntimePatches]
  >;
export type GlobalSettingsPatch = Omit<
  z.infer<typeof globalSettingsPatchSchema>,
  "agentRuntimes"
> & {
  agentRuntimes?: AgentRuntimesPatch | undefined;
};

export const autopilotSettingsPatchSchema = z.strictObject({
  alwaysStartQaReviewsFresh: z.boolean().optional(),
  rules: z.array(autopilotRuleSchema.strict()).optional(),
});
export type AutopilotSettingsPatch = z.infer<typeof autopilotSettingsPatchSchema>;
export const customAgentRoleEditsSchema = z.strictObject({
  create: z.array(customAgentRoleSchema).optional(),
  update: z
    .record(z.string().min(1), settingsFieldsPatchSchema(customAgentRoleSchema.omit({ id: true })))
    .optional(),
  remove: z.array(z.string().min(1)).optional(),
});
export const settingsSnapshotSaveInputSchema = z.strictObject({
  global: globalSettingsPatchSchema.optional(),
  workspaces: z.record(workspaceIdSchema, workspaceSettingsPatchSchema).optional(),
  autopilot: autopilotSettingsPatchSchema.optional(),
  customAgentRoles: customAgentRoleEditsSchema.optional(),
});
export type SettingsSnapshotSaveInput = Omit<
  z.infer<typeof settingsSnapshotSaveInputSchema>,
  "global"
> & {
  global?: GlobalSettingsPatch | undefined;
};

/** A server settings read may include the machine settings of one selected runner. */
export const settingsRunnerInputSchema = z.strictObject({
  targetRunnerId: runnerIdSchema.optional(),
});
export const settingsPreviewInputSchema = settingsRunnerInputSchema.extend({
  snapshot: settingsSnapshotSaveInputSchema,
});
export const settingsCommitInputSchema = settingsPreviewInputSchema.extend({
  runtimeConfirmation: z.string().trim().min(1).optional(),
});
export const workspaceConfigReadInputSchema = z.strictObject({
  workspaceId: workspaceIdSchema,
  targetRunnerId: runnerIdSchema.nullish(),
});
