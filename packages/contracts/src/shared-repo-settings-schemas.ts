import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import {
  namingModelSchema,
  persistedAgentModelDefaultSchema,
  repoActionListSchema,
  effectiveRepoActionsSchema,
  repoConfigSchema,
} from "./config-schemas";
import { gitTargetBranchSchema } from "./git-schemas";
import {
  agentPromptAppendSchema,
  agentPromptOverrideSchema,
  agentPromptTemplateIdSchema,
  type PromptOwnerKind,
} from "./prompt-schemas";
import { agentRoleSchema } from "./agent-workflow-schemas";
import { workflowIdSchema } from "./workflow-condition-schemas";
import {
  SHARED_KEYED_SETTING_NAMES,
  SHARED_SCALAR_SETTING_NAMES,
  SHARED_SETTING_NAMES,
  type SharedScalarSettingName,
  type SharedSettingName,
} from "./shared-setting-key-schemas";
import type { RepoConfig } from "./config-schemas";
import { workspaceRefSchema } from "./workspace-id-schemas";

/** The shared settings file, relative to the checkout root. */
export const SHARED_SETTINGS_FILE_PATH = ".openducktor.json";
export const SHARED_SETTINGS_FILE_VERSION = 1;

/** The revision of a file that does not exist. */
export const ABSENT_FILE_REVISION = "absent";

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

const sharedCopyPathSchema = z.string().superRefine((value, context) => {
  const problem = copyPathProblem(value);
  if (problem !== null) context.addIssue({ code: "custom", message: problem });
});

const sharedRoleDefaultsSchema = z.record(agentRoleSchema, persistedAgentModelDefaultSchema);

/** A prompt override in the settings file. The file leaves out `enabled` when it is true. */
const sharedPromptOverrideSchema = agentPromptOverrideSchema.strict();
/** A prompt append in the settings file. A missing `enabled` is true. */
const sharedPromptAppendSchema = agentPromptAppendSchema
  .extend({ enabled: z.boolean().optional() })
  .strict();

const OWNER_KIND_MESSAGE = 'Use the owner kind "role", "workflow", or "feature".';

/** The prompt entries of a settings file, by owner kind, then owner ID, then prompt ID. */
const sharedPromptMapSchema = <Value extends z.ZodType>(value: Value) => {
  const owners = z
    .record(agentPromptTemplateIdSchema, z.record(agentPromptTemplateIdSchema, value))
    .optional();
  return z.strictObject(
    { role: owners, workflow: owners, feature: owners } satisfies Record<
      PromptOwnerKind,
      typeof owners
    >,
    { error: (issue) => (issue.code === "unrecognized_keys" ? OWNER_KIND_MESSAGE : undefined) },
  );
};
const sharedPromptOverridesSchema = sharedPromptMapSchema(sharedPromptOverrideSchema);
const sharedPromptAppendsSchema = sharedPromptMapSchema(sharedPromptAppendSchema);

/**
 * The settings of one repository workflow. Keys use authored workflow and role IDs: a prompt of
 * the workflow is under `workflow.<authored workflow ID>`, and a prompt of a bundled role under
 * `role.<authored role ID>`.
 */
export const sharedWorkflowSettingsSchema = z.strictObject({
  agentDefaults: sharedRoleDefaultsSchema.optional(),
  promptOverrides: sharedPromptOverridesSchema.optional(),
  promptAppends: sharedPromptAppendsSchema.optional(),
});
export type SharedWorkflowSettings = z.infer<typeof sharedWorkflowSettingsSchema>;

/**
 * The settings file. An omitted setting uses the local value. An empty list is a value, except for
 * `actions`: each action is its own setting, and the local actions follow the repository actions.
 */
export const sharedRepoSettingsFileSchema = z.strictObject({
  version: z.literal(SHARED_SETTINGS_FILE_VERSION),
  defaultTargetBranch: gitTargetBranchSchema.strict().optional(),
  branchPrefix: z.string().trim().min(1).optional(),
  defaultModel: persistedAgentModelDefaultSchema.optional(),
  namingModel: namingModelSchema.strict().optional(),
  agentDefaults: sharedRoleDefaultsSchema.optional(),
  promptOverrides: sharedPromptOverridesSchema.optional(),
  promptAppends: sharedPromptAppendsSchema.optional(),
  actions: repoActionListSchema.optional(),
  beforeWorktreeRemoval: z.array(z.string().trim().min(1)).optional(),
  worktreeCopyPaths: z.array(sharedCopyPathSchema).optional(),
  workflowSettings: z.record(workflowIdSchema, sharedWorkflowSettingsSchema).optional(),
});
export type SharedRepoSettingsFile = z.infer<typeof sharedRepoSettingsFileSchema>;

/** A file problem that names the file, the field when known, and what the user can do. */
export const sharedFileProblemSchema = z.strictObject({
  path: z.string().min(1),
  field: z.string().min(1).optional(),
  message: z.string().min(1),
  nextAction: z.string().min(1),
});
export type SharedFileProblem = z.infer<typeof sharedFileProblemSchema>;

export const sharedSettingsFileStateSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("missing"), revision: z.literal(ABSENT_FILE_REVISION) }),
  z.strictObject({
    state: z.literal("valid"),
    revision: z.string().min(1),
    values: sharedRepoSettingsFileSchema,
  }),
  z.strictObject({
    state: z.literal("invalid"),
    revision: z.string().min(1),
    text: z.string(),
    problem: sharedFileProblemSchema,
  }),
  z.strictObject({ state: z.literal("unreadable"), problem: sharedFileProblemSchema }),
]);
export type SharedSettingsFileState = z.infer<typeof sharedSettingsFileStateSchema>;

/** What a bundled role of a workflow file may do, for the trust review. */
export const sharedWorkflowRoleAccessSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string(),
  workspaceAccess: z.enum(["read", "write"]),
  tools: z.array(z.string()),
});

export const sharedWorkflowFileReviewSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("valid"),
    path: z.string().min(1),
    authoredWorkflowId: workflowIdSchema,
    /** The host ID of the workflow. Tasks and settings use it. */
    workflowId: workflowIdSchema,
    label: z.string(),
    text: z.string(),
    /** The revision of the text. A removal of the file names it. */
    revision: z.string().min(1),
    roles: z.array(sharedWorkflowRoleAccessSchema),
  }),
  z.strictObject({
    state: z.literal("invalid"),
    path: z.string().min(1),
    text: z.string(),
    revision: z.string().min(1),
    problem: sharedFileProblemSchema,
  }),
  z.strictObject({
    state: z.literal("unreadable"),
    path: z.string().min(1),
    problem: sharedFileProblemSchema,
  }),
]);
export type SharedWorkflowFileReview = z.infer<typeof sharedWorkflowFileReviewSchema>;

export const sharedSettingSourceSchema = z.enum(["local", "default", "local_override", "shared"]);
export type SharedSettingSource = z.infer<typeof sharedSettingSourceSchema>;

/** The source of one scalar setting, or of one entry of a keyed setting. */
export const sharedSettingSourceRowSchema = z.union([
  z.strictObject({
    name: z.enum(SHARED_SCALAR_SETTING_NAMES),
    source: sharedSettingSourceSchema,
  }),
  z.strictObject({
    name: z.enum(SHARED_KEYED_SETTING_NAMES),
    entry: z.string().min(1),
    source: sharedSettingSourceSchema,
  }),
]);
export type SharedSettingSourceRow = z.infer<typeof sharedSettingSourceRowSchema>;

/** The repository config field of each shared setting. */
export const SHARED_SETTING_FIELDS = {
  defaultTargetBranch: "defaultTargetBranch",
  branchPrefix: "branchPrefix",
  defaultModel: "defaultModel",
  namingModel: "namingModel",
  agentDefaults: "agentDefaults",
  promptOverrides: "promptOverrides",
  promptAppends: "promptAppends",
  actions: "actions",
  beforeWorktreeRemoval: "hooks",
  worktreeCopyPaths: "worktreeCopyPaths",
} as const satisfies Record<SharedSettingName, keyof RepoConfig>;

/** The repository config field that holds the shared setting `Name`. */
export type SharedSettingField<Name extends SharedSettingName = SharedSettingName> =
  (typeof SHARED_SETTING_FIELDS)[Name];

/** The value of a scalar setting. Only `beforeWorktreeRemoval` lives inside its field. */
export type SharedScalarSettingValue<Name extends SharedScalarSettingName> =
  Name extends "beforeWorktreeRemoval"
    ? RepoConfig["hooks"]["beforeWorktreeRemoval"]
    : RepoConfig[SharedSettingField<Name>];

/** The value of a scalar setting in a repository config, in the form of the settings file. */
export const sharedScalarSettingValue = <Name extends SharedScalarSettingName>(
  config: Pick<RepoConfig, SharedSettingField<SharedScalarSettingName>>,
  name: Name,
): SharedScalarSettingValue<Name> =>
  // SAFETY: each branch reads the field that SHARED_SETTING_FIELDS names for `name`, which is the
  // value type that SharedScalarSettingValue gives for it. TypeScript cannot narrow `Name` here.
  (name === "beforeWorktreeRemoval"
    ? config.hooks.beforeWorktreeRemoval
    : config[SHARED_SETTING_FIELDS[name]]) as SharedScalarSettingValue<Name>;

// SAFETY: the mask has one true entry for each value of SHARED_SETTING_FIELDS.
const sharedFieldMask = Object.fromEntries(
  Object.values(SHARED_SETTING_FIELDS).map((field) => [field, true]),
) as { [Field in SharedSettingField]: true };

/** The shared fields of a repository configuration, with host IDs in every key. */
export const sharedRepoSettingsValuesSchema = repoConfigSchema.pick(sharedFieldMask).strict();
export type SharedRepoSettingsValues = z.infer<typeof sharedRepoSettingsValuesSchema>;

export const sharedSettingNameSchema = z.enum(SHARED_SETTING_NAMES);

/** The settings that a broken trusted settings file blocks, and its problem. */
export const sharedSettingsBlockSchema = z.strictObject({
  names: z.array(sharedSettingNameSchema),
  problem: sharedFileProblemSchema,
});
export type SharedSettingsBlock = z.infer<typeof sharedSettingsBlockSchema>;

/**
 * The effective settings of a workspace. A blocked setting keeps its local value, and
 * `blockedSharedSettings` names it. The field is required, so a saved `RepoConfig` cannot stand in
 * for an effective config. An older host does not send it, and the read sets it to null.
 */
export const effectiveRepoConfigSchema = repoConfigSchema.extend({
  actions: effectiveRepoActionsSchema.default(() => ({ items: [], defaultActionId: null })),
  blockedSharedSettings: sharedSettingsBlockSchema.nullable().default(null),
});
export type EffectiveRepoConfig = z.infer<typeof effectiveRepoConfigSchema>;

/**
 * The trust of the shared files of a checkout. A trusted checkout whose commands changed after the
 * trust runs no shared command until the user trusts the new commands.
 */
export const sharedFilesTrustSchema = z.enum(["untrusted", "trusted", "commands_changed"]);
export type SharedFilesTrust = z.infer<typeof sharedFilesTrustSchema>;

/** One command of the settings file that trust covers, in the order of `SHARED_COMMAND_SETTINGS`. */
export const sharedCommandSchema = z.discriminatedUnion("setting", [
  z.strictObject({
    setting: z.literal("actions"),
    id: z.string().min(1),
    name: z.string(),
    command: z.string(),
    runOnWorktreeCreate: z.boolean(),
  }),
  z.strictObject({
    setting: z.literal("beforeWorktreeRemoval"),
    commands: z.array(z.string()),
  }),
]);
export type SharedCommand = z.infer<typeof sharedCommandSchema>;

/** The commands of the settings file that trust covers: `actions` and `beforeWorktreeRemoval`. */
export const sharedCommandsReviewSchema = z.strictObject({
  /** The digest of the current commands. Null when the file has no readable values. */
  digest: z.string().min(1).nullable(),
  items: z.array(sharedCommandSchema),
});
export type SharedCommandsReview = z.infer<typeof sharedCommandsReviewSchema>;

/** The review of the shared files of a checkout, for Repository Settings. */
export const repoSharedSettingsReviewSchema = z.strictObject({
  workspaceId: z.string().min(1),
  /** The runner of the checkout. The trust of the shared files belongs to this checkout. */
  runnerId: runnerIdSchema,
  repoPath: z.string().min(1),
  settingsPath: z.string().min(1),
  workflowsPath: z.string().min(1),
  trust: sharedFilesTrustSchema,
  /** The revision of the settings file and each workflow file. A trust grant names it. */
  reviewRevision: z.string().min(1),
  settings: sharedSettingsFileStateSchema,
  commands: sharedCommandsReviewSchema,
  workflows: z.array(sharedWorkflowFileReviewSchema),
  /** The effective values. Blocked settings show their local values. */
  effective: sharedRepoSettingsValuesSchema,
  /** The source of each scalar setting and each keyed entry, in the order of the file fields. */
  sources: z.array(sharedSettingSourceRowSchema),
  blocked: sharedSettingsBlockSchema.nullable(),
  /** File entries without an owner on this host. They have no effect. */
  inactive: z.array(z.strictObject({ field: z.string().min(1), message: z.string().min(1) })),
});
export type RepoSharedSettingsReview = z.infer<typeof repoSharedSettingsReviewSchema>;

export const sharedRepoSettingsSaveInputSchema = z.strictObject({
  scope: workspaceRefSchema,
  expectedRevision: z.string().min(1),
  file: sharedRepoSettingsFileSchema,
});
export type SharedRepoSettingsSaveInput = z.input<typeof sharedRepoSettingsSaveInputSchema>;

export const sharedFileSaveResultSchema = z.strictObject({
  path: z.string().min(1),
  revision: z.string().min(1),
});
export type SharedFileSaveResult = z.infer<typeof sharedFileSaveResultSchema>;

export const sharedRepoSettingsTrustInputSchema = z.strictObject({
  scope: workspaceRefSchema,
  decision: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("trust"),
      reviewRevision: z.string().min(1),
      /** The command digest of the review. The host trusts only these commands. */
      commandsDigest: z.string().min(1).nullable(),
    }),
    z.strictObject({ kind: z.literal("revoke") }),
  ]),
});
export type SharedRepoSettingsTrustInput = z.input<typeof sharedRepoSettingsTrustInputSchema>;
