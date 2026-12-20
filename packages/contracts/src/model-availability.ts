import { z } from "zod";

const id = z.string().trim().min(1);
export const disabledProviderModelsSchema = z.strictObject({
  providerId: id,
  modelIds: z
    .array(id)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, "List each model ID once."),
});
export type DisabledProviderModels = z.infer<typeof disabledProviderModelsSchema>;

export const disabledModelsSchema = z
  .array(disabledProviderModelsSchema)
  .refine(
    (rows) => new Set(rows.map((row) => row.providerId)).size === rows.length,
    "List each provider once.",
  );
