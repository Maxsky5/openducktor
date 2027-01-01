import { z } from "zod";
import { runtimeKindSchema } from "../agent-runtime-schemas";
import { runtimeProfileIdSchema } from "../runtime-profile-schemas";
import {
  usageSourceSchema,
  usageReportReadInputSchema,
  usageReportSchema,
  usageGranularitySchema,
} from "../usage-schemas";
import {
  runtimeMachineValuesSchema,
  runtimeProfileEditSchema,
  runtimeProfilesSchema,
} from "./runner-store-operation-schemas";
import {
  emptyOperationInputSchema,
  voidOperationResultSchema,
  type RunnerLinkOperationSchema,
} from "./runner-operation-base";

// The runtime profiles and the Usage index of a runner. The runner keeps the profiles, their
// secrets, and the Usage index of its runtime history. The server reaches them only through these
// operations.

/**
 * A planned change of the runtime profiles, without secret values. The runner keeps no plan: the
 * commit sends the edit again, and the runner plans it again.
 */
export const runtimeProfilePlanSchema = z.object({
  currentProfiles: runtimeProfilesSchema,
  nextProfiles: runtimeProfilesSchema,
  changed: z.boolean(),
  createdProfileIds: z.array(runtimeProfileIdSchema),
  secretChangedProfileIds: z.array(runtimeProfileIdSchema),
  removedProfiles: runtimeProfilesSchema,
  loginFolderChangedProfiles: runtimeProfilesSchema,
  defaultProfileMirrors: z.partialRecord(runtimeKindSchema, runtimeMachineValuesSchema),
});

export const RUNTIME_PROFILE_OPERATIONS = {
  "runtimeProfiles.listActive": {
    input: emptyOperationInputSchema,
    result: runtimeProfilesSchema,
    access: "read",
  },
  "runtimeProfiles.listRemovedSummaries": {
    input: emptyOperationInputSchema,
    result: z.array(
      z.object({ id: runtimeProfileIdSchema, runtimeKind: runtimeKindSchema, name: z.string() }),
    ),
    access: "read",
  },
  /** Plans a change of the profiles. The runner keeps nothing of the plan. */
  "runtimeProfiles.planPatch": {
    input: runtimeProfileEditSchema,
    result: runtimeProfilePlanSchema,
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

export const USAGE_OPERATIONS = {
  "usage.histories": {
    input: z.strictObject({ runtime: runtimeKindSchema.nullable() }),
    result: z.array(z.object({ id: usageSourceSchema.shape.id, key: z.string().min(1) })),
    access: "read",
  },
  "usage.read": {
    input: usageReportReadInputSchema.omit({ targetRunnerId: true, readyRunners: true }).extend({
      /** A null start selects all time. The runner then starts at its earliest activity. */
      range: usageReportSchema.shape.range.extend({
        start: usageReportSchema.shape.range.shape.start.nullable(),
      }),
      timeZone: z.string().min(1),
      /** The granularity of the range. A range without a start has none. */
      granularity: usageGranularitySchema.optional(),
      excludeSourceIds: z.array(usageSourceSchema.shape.id).optional(),
    }),
    result: usageReportSchema,
    cancellable: true,
    access: "read",
  },
  "usage.resolveSources": {
    input: z.strictObject({ profiles: runtimeProfilesSchema }),
    result: z.array(usageSourceSchema),
    access: "read",
  },
  /**
   * Sets the Usage sources of committed profiles. The runner sets them only when `commitSeq` is
   * still the latest profile commit of the server after it resolved the sources.
   */
  "usage.syncCommittedProfiles": {
    input: z.strictObject({
      profiles: runtimeProfilesSchema,
      commitSeq: z.number().int().nonnegative(),
    }),
    result: voidOperationResultSchema,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

export const USAGE_SERVER_REQUESTS = {
  "usage.profileCommitSeqRead": {
    input: emptyOperationInputSchema,
    result: z.object({ commitSeq: z.number().int().nonnegative() }),
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
