import { z } from "zod";
import {
  emptyOperationInputSchema,
  voidOperationResultSchema,
  type RunnerLinkOperationSchema,
} from "./runner-operation-base";

/**
 * The report of a stop phase of a runner. The runner stops its parts in its own order, logs each
 * part, and goes on after a failed part. The server adds these failures to its shutdown report.
 */
export const runnerStopReportSchema = z.strictObject({
  /** Each failure of a part as "part: message", in stop order. */
  failedSteps: z.array(z.string()),
  /** The message of the first failure of the lifecycle log of the runner. */
  loggingFailure: z.string().nullable(),
});
export type RunnerStopReport = z.infer<typeof runnerStopReportSchema>;

/**
 * The start and the stop phases of a runner. The server calls each one at its place in the host
 * start and shutdown. The runner owns the parts of each phase and their order.
 */
export const LIFECYCLE_OPERATIONS = {
  /** Starts the runner work after the server is ready for it. */
  "lifecycle.start": { input: emptyOperationInputSchema, result: voidOperationResultSchema },
  /**
   * Stops the runner work that gives results to the server, so the server can apply the last
   * results before it stops its own services.
   */
  "lifecycle.quiesce": { input: emptyOperationInputSchema, result: runnerStopReportSchema },
  /** Stops the other runner work, after the server stopped the work that uses it. */
  "lifecycle.stop": { input: emptyOperationInputSchema, result: runnerStopReportSchema },
  /** Closes the runner resources, after the server applied the last runner results. */
  "lifecycle.close": { input: emptyOperationInputSchema, result: runnerStopReportSchema },
} satisfies Record<string, RunnerLinkOperationSchema>;
