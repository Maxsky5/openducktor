import { z } from "zod";
import { runnerIdSchema } from "./runner-id-schemas";
import { workspaceRefSchema } from "./workspace-id-schemas";

export const MIN_BRANCH_AUTO_UPDATE_INTERVAL_MINUTES = 1;
export const MAX_BRANCH_AUTO_UPDATE_INTERVAL_MINUTES = 1440;

/** The automatic update of the default target branch of a workspace, for all of its checkouts. */
export const branchAutoUpdateSchema = z.object({
  enabled: z.boolean(),
  /** The time from the end of an update to the start of the next one. */
  intervalMinutes: z
    .number()
    .int()
    .min(MIN_BRANCH_AUTO_UPDATE_INTERVAL_MINUTES)
    .max(MAX_BRANCH_AUTO_UPDATE_INTERVAL_MINUTES),
});
export type BranchAutoUpdate = z.infer<typeof branchAutoUpdateSchema>;

export const DEFAULT_BRANCH_AUTO_UPDATE: BranchAutoUpdate = { enabled: false, intervalMinutes: 5 };

const upToDateSchema = z.object({ outcome: z.literal("up_to_date"), branch: z.string() });
const updatedSchema = z.object({
  outcome: z.literal("updated"),
  branch: z.string(),
  commitOid: z.string(),
});
const notUpdatedSchema = z.object({
  outcome: z.literal("not_updated"),
  branch: z.string(),
  /** The reason and the action that the user can take. A command is between backticks. */
  message: z.string(),
});
const failedSchema = z.object({
  outcome: z.literal("failed"),
  /** Null when the host could not read the target branch. */
  branch: z.string().nullable(),
  /** What failed and the action that the user can take. A command is between backticks. */
  message: z.string(),
  /** The text of Git or of the system, which can have many lines. */
  details: z.string().optional(),
});

/** The result of one update of the default target branch in one checkout. */
export const branchUpdateOutcomeSchema = z.discriminatedUnion("outcome", [
  upToDateSchema,
  updatedSchema,
  notUpdatedSchema,
  failedSchema,
]);
export type BranchUpdateOutcome = z.infer<typeof branchUpdateOutcomeSchema>;

const checkedAt = { checkedAt: z.string() };
const branchUpdateResultSchema = z.discriminatedUnion("outcome", [
  upToDateSchema.extend(checkedAt),
  updatedSchema.extend(checkedAt),
  notUpdatedSchema.extend(checkedAt),
  failedSchema.extend(checkedAt),
]);
export type BranchUpdateResult = z.infer<typeof branchUpdateResultSchema>;

/** The last result of each online runner of a workspace with automatic updates. */
export const branchAutoUpdateSnapshotSchema = z.object({
  workspaceId: z.string().min(1),
  checkouts: z.array(
    z.object({
      runnerId: runnerIdSchema,
      /** Null while the first update runs. */
      result: branchUpdateResultSchema.nullable(),
    }),
  ),
});
export type BranchAutoUpdateSnapshot = z.infer<typeof branchAutoUpdateSnapshotSchema>;

export const branchAutoUpdateStatusRequestSchema = workspaceRefSchema;
/** Starts an update of one checkout now. The reply comes after the update. */
export const branchAutoUpdateRunRequestSchema = workspaceRefSchema.extend({
  targetRunnerId: runnerIdSchema,
});
