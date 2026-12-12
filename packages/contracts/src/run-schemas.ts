import { z } from "zod";
import { runnerIdSchema } from "./runner-id-schemas";
import {
  runtimeDescriptorSchema,
  runtimeKindSchema,
  stdioRuntimeIdentitySchema,
} from "./agent-runtime-schemas";
import {
  runtimeProfileIdSchema,
  runtimeProfileValidationInputSchema,
} from "./runtime-profile-schemas";

export const runtimeHealthSchema = z.object({
  kind: runtimeKindSchema,
  enabled: z.boolean().default(true).optional(),
  ok: z.boolean(),
  executablePath: z.string().nullable(),
  version: z.string().nullable(),
  error: z.string().nullable().optional(),
});
export type RuntimeHealth = z.infer<typeof runtimeHealthSchema>;

export const runtimeExecutableCheckInputSchema = z.discriminatedUnion("mode", [
  z.object({ runnerId: runnerIdSchema, mode: z.literal("discover") }).strict(),
  z
    .object({
      runnerId: runnerIdSchema,
      mode: z.literal("validate"),
      paths: z.partialRecord(runtimeKindSchema, z.string()).optional(),
      profiles: z.array(runtimeProfileValidationInputSchema).min(1).optional(),
    })
    .strict()
    .refine(
      (input) =>
        (input.paths !== undefined && Object.keys(input.paths).length > 0) ||
        (input.profiles !== undefined && input.profiles.length > 0),
      "Provide at least one runtime path or profile.",
    ),
]);
export type RuntimeExecutableCheckInput = z.infer<typeof runtimeExecutableCheckInputSchema>;

export const runtimeExecutableCheckResultSchema = z
  .object({
    kind: runtimeKindSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    path: z.string(),
    ok: z.boolean(),
    version: z.string().nullable(),
    error: z.string().nullable(),
  })
  .strict();
export type RuntimeExecutableCheckResult = z.infer<typeof runtimeExecutableCheckResultSchema>;

export const runtimeExecutableCheckSchema = z
  .object({
    runtimes: z.array(runtimeExecutableCheckResultSchema),
  })
  .strict();
export type RuntimeExecutableCheck = z.infer<typeof runtimeExecutableCheckSchema>;

export const repoStoreHealthCategorySchema = z.enum([
  "healthy",
  "check_call_failed",
  "database_unavailable",
]);
export type RepoStoreHealthCategory = z.infer<typeof repoStoreHealthCategorySchema>;

export const repoStoreHealthStatusSchema = z.enum(["ready", "degraded", "blocking"]);
export type RepoStoreHealthStatus = z.infer<typeof repoStoreHealthStatusSchema>;

export const repoStoreHealthSchema = z.object({
  category: repoStoreHealthCategorySchema,
  status: repoStoreHealthStatusSchema,
  isReady: z.boolean(),
  detail: z.string().nullable(),
  databasePath: z.string().nullable(),
});
export type RepoStoreHealth = z.infer<typeof repoStoreHealthSchema>;

export const toolExecutableSourceCategorySchema = z.enum([
  "bundled_electron_resource",
  "environment_override",
  "provided_path",
  "system_path",
  "unavailable",
]);
export type ToolExecutableSourceCategory = z.infer<typeof toolExecutableSourceCategorySchema>;

export const toolExecutableProvenanceSchema = z.object({
  path: z.string().nullable(),
  sourceCategory: toolExecutableSourceCategorySchema,
  displayLabel: z.string(),
  error: z.string().nullable(),
});
export type ToolExecutableProvenance = z.infer<typeof toolExecutableProvenanceSchema>;

export const pathCheckSchema = z
  .object({
    ok: z.boolean(),
    error: z.string().nullable(),
  })
  .strict();
export type PathCheck = z.infer<typeof pathCheckSchema>;

export const pathCheckInputSchema = z.strictObject({
  runnerId: runnerIdSchema,
  /** True to read the user environment of the runner again before the check. */
  force: z.boolean().optional(),
});

export const gitCheckSchema = z
  .object({
    ok: z.boolean(),
    executablePath: z.string().nullable(),
    version: z.string().nullable(),
    error: z.string().nullable(),
  })
  .strict();
export type GitCheck = z.infer<typeof gitCheckSchema>;

export const taskStoreCheckSchema = z.object({
  repoStoreHealth: repoStoreHealthSchema,
  taskStoreOk: z.boolean(),
  taskStorePath: z.string().nullable(),
  taskStoreError: z.string().nullable(),
});
export type TaskStoreCheck = z.infer<typeof taskStoreCheckSchema>;

export const runtimeRouteSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("local_http"),
      endpoint: z.string().trim().min(1),
    })
    .strict(),
  z
    .object({
      type: z.literal("stdio"),
      identity: stdioRuntimeIdentitySchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("host_service"),
      identity: stdioRuntimeIdentitySchema,
    })
    .strict(),
]);
export type RuntimeRoute = z.infer<typeof runtimeRouteSchema>;

export const taskWorktreeSummarySchema = z.object({
  workingDirectory: z.string().trim().min(1),
});
export type TaskWorktreeSummary = z.infer<typeof taskWorktreeSummarySchema>;

/** One running shared runtime instance. A replacement receives a new runtime ID. */
export const runtimeInstanceSummarySchema = z
  .object({
    kind: runtimeKindSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    runtimeId: z.string(),
    runtimeRoute: runtimeRouteSchema,
    startedAt: z.string(),
    descriptor: runtimeDescriptorSchema,
  })
  .strict();
export type RuntimeInstanceSummary = z.infer<typeof runtimeInstanceSummarySchema>;
