import { z } from "zod";

/** The ID of a runner. It stays the same at every start of the runner. */
export const runnerIdSchema = z.uuid();
export type RunnerId = z.infer<typeof runnerIdSchema>;

/** The input of a machine command that needs only its runner. */
export const runnerRefSchema = z.strictObject({ runnerId: runnerIdSchema });

/**
 * The input of a runner command whose command input is in `input`. The top-level `runnerId` names
 * the runner that runs the command.
 */
export const runnerCommandEnvelopeSchema = z.strictObject({
  runnerId: runnerIdSchema,
  input: z.unknown(),
});

/** A runner that the server knows. */
export const runnerSummarySchema = z.strictObject({
  runnerId: runnerIdSchema,
  /** True for the runner that runs in the process of the server. */
  embedded: z.boolean(),
});
export type RunnerSummary = z.infer<typeof runnerSummarySchema>;

/** The result of `runners_list`. */
export const runnersListResultSchema = z.strictObject({ runners: z.array(runnerSummarySchema) });
export type RunnersListResult = z.infer<typeof runnersListResultSchema>;
