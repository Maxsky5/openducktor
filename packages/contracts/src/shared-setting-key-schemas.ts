import { z } from "zod";

/** The repository settings that a team can share in the settings file of a checkout. */
export const SHARED_SETTING_NAMES = [
  "defaultTargetBranch",
  "branchPrefix",
  "defaultModel",
  "namingModel",
  "agentDefaults",
  "promptOverrides",
  "promptAppends",
  "environment",
  "actions",
  "beforeWorktreeRemoval",
  "worktreeCopyPaths",
] as const;
export type SharedSettingName = (typeof SHARED_SETTING_NAMES)[number];

/** The shared settings that hold one value. The others hold one value for each key. */
export const SHARED_SCALAR_SETTING_NAMES = [
  "defaultTargetBranch",
  "branchPrefix",
  "defaultModel",
  "namingModel",
  "beforeWorktreeRemoval",
  "worktreeCopyPaths",
] as const satisfies readonly SharedSettingName[];
export type SharedScalarSettingName = (typeof SHARED_SCALAR_SETTING_NAMES)[number];

/** The shared settings that run commands on the host. Trust covers their exact values. */
export const SHARED_COMMAND_SETTINGS = [
  "environment",
  "actions",
  "beforeWorktreeRemoval",
] as const satisfies readonly SharedSettingName[];
export type SharedCommandSettingName = (typeof SHARED_COMMAND_SETTINGS)[number];

/** True when the shared setting `name` runs commands on the host. */
export const isSharedCommandSetting = (name: SharedSettingName): name is SharedCommandSettingName =>
  SHARED_COMMAND_SETTINGS.some((command) => command === name);

/**
 * The keyed settings that hold a map, keyed by role or prompt key. A repository workflow keeps its
 * own entries of these settings under `workflowSettings` in the file.
 */
export const SHARED_MAP_SETTING_NAMES = [
  "agentDefaults",
  "promptOverrides",
  "promptAppends",
] as const satisfies readonly SharedSettingName[];
export type SharedMapSettingName = (typeof SHARED_MAP_SETTING_NAMES)[number];

/** The shared settings that hold one value for each key. `actions` holds one action for each ID. */
export const SHARED_KEYED_SETTING_NAMES = [
  ...SHARED_MAP_SETTING_NAMES,
  "environment",
  "actions",
] as const satisfies readonly SharedSettingName[];
export type SharedKeyedSettingName = (typeof SHARED_KEYED_SETTING_NAMES)[number];

/** One shared setting: a scalar setting, or one entry of a keyed setting. */
export type SharedSettingTarget =
  | { readonly name: SharedScalarSettingName }
  | { readonly name: SharedKeyedSettingName; readonly entry: string };

const scalarKeySchema = z
  .tuple([z.enum(SHARED_SCALAR_SETTING_NAMES)])
  .transform(([name]): SharedSettingTarget => ({ name }));
const keyedKeySchema = z
  .tuple([z.enum(SHARED_KEYED_SETTING_NAMES), z.string().min(1)])
  .transform(([name, entry]): SharedSettingTarget => ({ name, entry }));
const sharedSettingTupleSchema = z.union([scalarKeySchema, keyedKeySchema]);

/** One entry of a keyed shared setting, such as the model default of one role. */
export type SharedSettingEntry = Extract<SharedSettingTarget, { entry: string }>;

/**
 * A shared setting that an operation uses: a whole setting, or one entry of a keyed setting. An
 * entry with a local override needs no shared file.
 */
export type SharedSettingNeed = SharedSettingName | SharedSettingEntry;

/** The key of a shared setting: a JSON array of the setting name and, for a keyed setting, the entry. */
export const sharedSettingKey = (target: SharedSettingTarget): string =>
  JSON.stringify("entry" in target ? [target.name, target.entry] : [target.name]);

/** The target of a shared setting key, or null when the key has another form. */
export const parseSharedSettingKey = (key: string): SharedSettingTarget | null => {
  let value: unknown;
  try {
    value = JSON.parse(key);
  } catch {
    return null;
  }
  const parsed = sharedSettingTupleSchema.safeParse(value);
  if (!parsed.success) return null;
  return sharedSettingKey(parsed.data) === key ? parsed.data : null;
};

export const sharedSettingKeySchema = z
  .string()
  .refine(
    (key) => parseSharedSettingKey(key) !== null,
    'Use a shared setting key such as ["branchPrefix"], ["agentDefaults", roleId], or ["actions", actionId].',
  );

/** The keys of explicit local overrides, sorted and without duplicates. Absent means none. */
export const sharedSettingOverridesSchema = z
  .array(sharedSettingKeySchema)
  .transform((keys) => [...new Set(keys)].sort())
  .optional();
