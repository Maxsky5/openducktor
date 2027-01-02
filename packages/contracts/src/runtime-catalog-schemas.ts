import { z } from "zod";
import { agentModelCatalogSchema } from "./agent-engine-schemas";
import { runtimeDescriptorSchema } from "./agent-runtime-schemas";
import { runtimeWorkingDirectoryRefSchema } from "./agent-session-schemas";
import { skillCatalogSchema } from "./skill-schemas";
import { slashCommandCatalogSchema } from "./slash-command-schemas";
import { subagentCatalogSchema } from "./subagent-schemas";
import { isNoProjectWorkspace } from "./workspace-id-schemas";

export type AgentRuntimeCatalogSurface<Catalog> =
  | { status: "available"; catalog: Catalog }
  | { status: "failed"; message: string };

/**
 * A No project draft has no folder yet, so only No project can omit `workingDirectory`. The runner
 * then reads the catalog from its data folder.
 */
export const agentRuntimeLoadCatalogInputSchema = runtimeWorkingDirectoryRefSchema
  .partial({ workingDirectory: true })
  .refine(
    (input) => input.workingDirectory !== undefined || isNoProjectWorkspace(input.workspaceId),
    { path: ["workingDirectory"], message: "Select the working directory of the catalog." },
  );
export type AgentRuntimeLoadCatalogInput = z.infer<typeof agentRuntimeLoadCatalogInputSchema>;

export const agentRuntimeCatalogSchema = z
  .object({
    runtime: runtimeDescriptorSchema.optional(),
    models: catalogSurfaceSchema(agentModelCatalogSchema).optional(),
    slashCommands: catalogSurfaceSchema(slashCommandCatalogSchema).optional(),
    skills: catalogSurfaceSchema(skillCatalogSchema).optional(),
    subagents: catalogSurfaceSchema(subagentCatalogSchema).optional(),
  })
  .strict();
export type AgentRuntimeCatalog = z.infer<typeof agentRuntimeCatalogSchema>;

function catalogSurfaceSchema<CatalogSchema extends z.ZodType>(catalogSchema: CatalogSchema) {
  return z.discriminatedUnion("status", [
    z.object({ status: z.literal("available"), catalog: catalogSchema }).strict(),
    z.object({ status: z.literal("failed"), message: z.string().trim().min(1) }).strict(),
  ]);
}
