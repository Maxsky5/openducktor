import { z } from "zod";
import { runtimeKindSchema } from "./agent-runtime-schemas";
import {
  agentModelDefaultSchema,
  namingModelSchema,
  repoAgentDefaultsSchema,
} from "./config-schemas";
import { runnerIdSchema } from "./runner-id-schemas";
import { isDefaultRuntimeProfileId } from "./runtime-profile-schemas";

const id = z.string().trim().min(1);

/** A model of a runtime. Model choices apply to every profile of the runtime. */
export const modelRefSchema = z.strictObject({
  runtimeKind: runtimeKindSchema,
  providerId: id,
  modelId: id,
});
export type ModelRef = z.infer<typeof modelRefSchema>;

export const modelRefKey = ({ runtimeKind, providerId, modelId }: ModelRef): string =>
  JSON.stringify([runtimeKind, providerId, modelId]);

/** The model of a wider object, such as a default or a choice. */
export const toModelRef = ({ runtimeKind, providerId, modelId }: ModelRef): ModelRef => ({
  runtimeKind,
  providerId,
  modelId,
});

/** The saved choices of one model in one level. A missing value follows the next level. */
export const modelChoiceSchema = modelRefSchema.extend({
  enabled: z.boolean().optional(),
  favorite: z.boolean().optional(),
});
export type ModelChoice = z.infer<typeof modelChoiceSchema>;

const modelDefaultFields = {
  defaultModel: agentModelDefaultSchema.optional(),
  namingModel: namingModelSchema.optional(),
  agentDefaults: repoAgentDefaultsSchema.default({}),
};

/** The runner of a level. Null means all runners. */
const levelRunnerSchema = runnerIdSchema.nullable();

/** The default models of one level. */
export const modelDefaultsLevelSchema = z.strictObject({
  runnerId: levelRunnerSchema,
  ...modelDefaultFields,
});
export type ModelDefaultsLevel = z.infer<typeof modelDefaultsLevelSchema>;

export const modelSettingsLevelSchema = modelDefaultsLevelSchema.extend({
  choices: z.array(modelChoiceSchema),
});
export type ModelSettingsLevel = z.infer<typeof modelSettingsLevelSchema>;

/** The saved levels: one for all runners, and one for each runner with exceptions. */
export const modelSettingsSchema = z.strictObject({
  levels: z
    .array(modelSettingsLevelSchema)
    .refine(
      (levels) => new Set(levels.map(({ runnerId }) => runnerId)).size === levels.length,
      "List each level once.",
    ),
});
export type ModelSettings = z.infer<typeof modelSettingsSchema>;

export const modelDefaultSlotSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("default") }),
  z.strictObject({ kind: z.literal("naming") }),
  z.strictObject({ kind: z.literal("role"), roleId: id }),
]);
export type ModelDefaultSlot = z.infer<typeof modelDefaultSlotSchema>;

/** One change of one level. The host removes an exception that equals the inherited value. */
export const modelSettingsEditSchema = z.discriminatedUnion("type", [
  z
    .strictObject({
      type: z.literal("choices"),
      runnerId: levelRunnerSchema,
      models: z.array(modelRefSchema).min(1),
      enabled: z.boolean().optional(),
      favorite: z.boolean().optional(),
    })
    .refine(
      ({ enabled, favorite }) => enabled !== undefined || favorite !== undefined,
      "Set enabled or favorite.",
    ),
  /** A null model clears the value of the level. */
  z
    .strictObject({
      type: z.literal("default"),
      runnerId: levelRunnerSchema,
      slot: modelDefaultSlotSchema,
      model: agentModelDefaultSchema.nullable(),
    })
    .refine(
      ({ runnerId, model }) =>
        runnerId !== null ||
        !model?.runtimeProfileId ||
        isDefaultRuntimeProfileId(model.runtimeKind, model.runtimeProfileId),
      "A default for all runners uses the built-in profile. Select a runner to use a named profile.",
    ),
  /** Removes every exception of the runner. */
  z.strictObject({ type: z.literal("reset"), runnerId: runnerIdSchema }),
]);
export type ModelSettingsEdit = z.infer<typeof modelSettingsEditSchema>;

/** A saved default that uses a model. */
export const modelDefaultUseSchema = z.strictObject({
  /** The level that saves the default, or the repository. A level without a runner is the shared one. */
  owner: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("level"), runnerId: levelRunnerSchema }),
    z.strictObject({ type: z.literal("repository"), workspaceId: id, workspaceName: z.string() }),
  ]),
  slot: modelDefaultSlotSchema,
  model: agentModelDefaultSchema,
});
export type ModelDefaultUse = z.infer<typeof modelDefaultUseSchema>;

/** What an edit breaks when it turns models off. */
export const modelSettingsImpactSchema = z.strictObject({
  /** The defaults that stay and lose their model. */
  uses: z.array(modelDefaultUseSchema),
  /** The repositories whose defaults the host could not read. */
  failures: z.array(
    z.strictObject({
      workspaceId: id,
      workspaceName: z.string(),
      /** The runner of the checkout. Null for the settings of the server. */
      runnerId: runnerIdSchema.nullable(),
      message: z.string(),
    }),
  ),
});
export type ModelSettingsImpact = z.infer<typeof modelSettingsImpactSchema>;

export const modelSettingsUpdateInputSchema = z.strictObject({
  edit: modelSettingsEditSchema,
  /** The other IDs of the edited models in the catalogs of the client. A default can save one. */
  aliases: z
    .array(z.strictObject({ model: modelRefSchema, modelIds: z.array(id).min(1) }))
    .optional(),
  /** The impact that the user accepted. The host asks again when the edit breaks more. */
  confirmed: modelSettingsImpactSchema.optional(),
});
export type ModelSettingsUpdateInput = z.infer<typeof modelSettingsUpdateInputSchema>;

/** An unconfirmed edit saved nothing. */
export const modelSettingsUpdateResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("saved"), settings: modelSettingsSchema }),
  z.strictObject({ status: z.literal("unconfirmed"), impact: modelSettingsImpactSchema }),
]);
export type ModelSettingsUpdateResult = z.infer<typeof modelSettingsUpdateResultSchema>;
