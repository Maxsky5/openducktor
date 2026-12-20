import { z } from "zod";
import { disabledModelsSchema } from "./model-availability";
import {
  knownRuntimeKindValues,
  type RuntimeKind,
  runtimeKindSchema,
} from "./agent-runtime-schemas";
import { type RuntimeProfileId, runtimeProfileIdSchema } from "./runtime-profile-id-schema";

export { type RuntimeProfileId, runtimeProfileIdSchema } from "./runtime-profile-id-schema";

export const RUNTIME_PROFILE_VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const runtimeProfileNameSchema = z.string().trim().min(1).max(64);

/** The default profile of a harness uses its runtime kind as its ID. */
export const defaultRuntimeProfileId = (kind: RuntimeKind): RuntimeProfileId => kind;

/** Resolve an optional profile ID to the default profile of its harness. */
export const resolveRuntimeProfileId = (
  kind: RuntimeKind,
  profileId?: string | null,
): RuntimeProfileId => profileId ?? defaultRuntimeProfileId(kind);

export const isDefaultRuntimeProfileId = (kind: RuntimeKind, profileId: string): boolean =>
  profileId === defaultRuntimeProfileId(kind);

const DEFAULT_RUNTIME_PROFILE_IDS = new Set<string>(knownRuntimeKindValues);

/** True when `profileId` is the default profile ID of any known runtime kind. */
export const isKnownDefaultRuntimeProfileId = (profileId: string): boolean =>
  DEFAULT_RUNTIME_PROFILE_IDS.has(profileId);

/** True when `profileId` is the default profile ID of a different runtime kind. */
export const isMismatchedDefaultRuntimeProfileId = (
  kind: RuntimeKind,
  profileId: string,
): boolean =>
  !isDefaultRuntimeProfileId(kind, profileId) && isKnownDefaultRuntimeProfileId(profileId);

/**
 * True when an optional session profile ID and optional model profile ID do not conflict.
 * Either field may be omitted to inherit the other or the harness default.
 */
export const matchesSessionRuntimeProfile = (
  runtimeKind: RuntimeKind,
  sessionRuntimeProfileId: RuntimeProfileId | undefined,
  modelRuntimeProfileId: RuntimeProfileId | undefined,
): boolean =>
  resolveRuntimeProfileId(runtimeKind, sessionRuntimeProfileId ?? modelRuntimeProfileId) ===
  resolveRuntimeProfileId(runtimeKind, modelRuntimeProfileId ?? sessionRuntimeProfileId);

export const runtimeProfileVariableNameSchema = z
  .string()
  .regex(
    RUNTIME_PROFILE_VARIABLE_NAME_PATTERN,
    "Variable names must start with a letter or _ and contain only letters, digits, and _.",
  );

/** Host settings data. Secret variables never carry their value. */
export const runtimeProfileVariableSchema = z.discriminatedUnion("secret", [
  z.strictObject({
    name: runtimeProfileVariableNameSchema,
    secret: z.literal(false),
    value: z.string(),
  }),
  z.strictObject({
    name: runtimeProfileVariableNameSchema,
    secret: z.literal(true),
  }),
]);
export type RuntimeProfileVariable = z.infer<typeof runtimeProfileVariableSchema>;

/** Save input for a runtime profile variable. */
export const runtimeProfileVariableInputSchema = z.union([
  z.strictObject({
    name: runtimeProfileVariableNameSchema,
    secret: z.literal(false),
    value: z.string(),
  }),
  z.strictObject({
    name: runtimeProfileVariableNameSchema,
    secret: z.literal(true),
    value: z.string(),
  }),
  z.strictObject({
    name: runtimeProfileVariableNameSchema,
    secret: z.literal(true),
    keep: z.literal(true),
  }),
]);
export type RuntimeProfileVariableInput = z.infer<typeof runtimeProfileVariableInputSchema>;

export const runtimeProfileSettingsSchema = z.strictObject({
  disabledModels: disabledModelsSchema.optional(),
  id: runtimeProfileIdSchema,
  runtimeKind: runtimeKindSchema,
  name: runtimeProfileNameSchema,
  enabled: z.boolean(),
  executablePath: z.string(),
  loginFolder: z.string().nullable(),
  arguments: z.array(z.string()),
  environment: z.array(runtimeProfileVariableSchema),
});
export type RuntimeProfileSettings = z.infer<typeof runtimeProfileSettingsSchema>;

export const runtimeProfileCreateInputSchema = z.strictObject({
  disabledModels: disabledModelsSchema.optional(),
  runtimeKind: runtimeKindSchema,
  name: runtimeProfileNameSchema,
  enabled: z.boolean(),
  executablePath: z.string(),
  loginFolder: z.string().nullable(),
  arguments: z.array(z.string()),
  environment: z.array(runtimeProfileVariableInputSchema),
});
export type RuntimeProfileCreateInput = z.infer<typeof runtimeProfileCreateInputSchema>;

export const runtimeProfileUpdateInputSchema = z.strictObject({
  disabledModels: disabledModelsSchema.optional(),
  id: runtimeProfileIdSchema,
  name: runtimeProfileNameSchema.optional(),
  enabled: z.boolean().optional(),
  executablePath: z.string().optional(),
  loginFolder: z.string().nullable().optional(),
  arguments: z.array(z.string()).optional(),
  environment: z.array(runtimeProfileVariableInputSchema).optional(),
});
export type RuntimeProfileUpdateInput = z.infer<typeof runtimeProfileUpdateInputSchema>;

export const runtimeProfilesPatchSchema = z.strictObject({
  create: z.array(runtimeProfileCreateInputSchema).optional(),
  update: z.array(runtimeProfileUpdateInputSchema).optional(),
  remove: z.array(runtimeProfileIdSchema).optional(),
});
export type RuntimeProfilesPatch = z.infer<typeof runtimeProfilesPatchSchema>;

/** Draft profile settings without secret values for executable validation. */
export const runtimeProfileValidationInputSchema = z.strictObject({
  id: runtimeProfileIdSchema,
  runtimeKind: runtimeKindSchema,
  executablePath: z.string(),
  loginFolder: z.string().nullable().optional(),
  arguments: z.array(z.string()).optional(),
  environment: z.array(runtimeProfileVariableSchema).optional(),
});
export type RuntimeProfileValidationInput = z.infer<typeof runtimeProfileValidationInputSchema>;

/** Helper to identify whether a runtime profile is enabled and has an executable path. */
export const isRuntimeProfileConfiguredAndEnabled = (
  profile: Pick<RuntimeProfileSettings, "enabled" | "executablePath">,
): boolean => profile.enabled && profile.executablePath.trim().length > 0;
