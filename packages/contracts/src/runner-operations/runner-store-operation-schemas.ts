import { cloneUrlSchema } from "../workspace-provider-setup-schemas";
import { z } from "zod";
import {
  globalSettingsPatchSchema,
  machineEditsSchema,
  machineValuesSchema,
  localCheckoutValuesSchema,
} from "../config-schemas";
import {
  runtimeProfileIdSchema,
  runtimeProfileSettingsSchema,
  runtimeProfilesPatchSchema,
} from "../runtime-profile-schemas";
import {
  emptyOperationInputSchema,
  voidOperationResultSchema,
  type RunnerLinkOperationSchema,
} from "./runner-operation-base";

// The operations of the runner store: the checkouts, the machine settings, and the branch claims of
// the runner. The server reads and changes them only through these operations. Each schema has the
// shape of its host port type. Maps of the port types cross the link as arrays of entries.

const workspaceInput = z.strictObject({ workspaceId: z.string() });

export const workspaceCheckoutSchema = z.object({
  workspaceId: z.string(),
  repoPath: z.string(),
  worktreeBasePath: z.string().nullable(),
});

const checkoutInventorySchema = workspaceCheckoutSchema.extend({
  trustDeclined: z.boolean().optional(),
  overrides: machineValuesSchema.optional(),
  local: localCheckoutValuesSchema.optional(),
});

/** The machine settings of a runtime kind, which the default profile of that kind mirrors. */
export const runtimeMachineValuesSchema = z.object({
  enabled: z.boolean(),
  executablePath: z.string(),
});

export const runtimeProfilesSchema = z.array(runtimeProfileSettingsSchema);

export const runtimeProfileEditSchema = z.strictObject({
  patch: runtimeProfilesPatchSchema.optional(),
  agentRuntimesPatch: globalSettingsPatchSchema.shape.agentRuntimes,
});

const sharedFilesTrustRecordSchema = z.object({
  repoPath: z.string(),
  commandsDigest: z.string().nullable(),
});

/** A change of the trust of the shared files of a workspace. The runner applies it to its record. */
export const sharedFilesTrustChangeSchema = z.discriminatedUnion("kind", [
  /** Trusts the current checkout and the reviewed commands. */
  z.strictObject({
    kind: z.literal("trust"),
    commandsDigest: z.string().nullable(),
    reviewRevision: z.string().min(1).optional(),
  }),
  z.strictObject({ kind: z.literal("decline") }),
  z.strictObject({ kind: z.literal("revoke") }),
  /** The user saved these commands, so a trusted checkout trusts them. Other trust stays. */
  z.strictObject({ kind: z.literal("saved_commands"), commandsDigest: z.string() }),
]);
export type SharedFilesTrustChange = z.infer<typeof sharedFilesTrustChangeSchema>;

export const CHECKOUT_OPERATIONS = {
  "placement.inspect": {
    input: workspaceInput.extend({ taskId: z.string().min(1) }),
    result: z.object({ state: z.enum(["prepared", "absent", "unsettled"]) }),
    access: "read",
  },
  "checkouts.clone": {
    input: z.strictObject({ url: cloneUrlSchema, destination: z.string().min(1) }),
    result: z.object({ repoPath: z.string().min(1) }),
  },
  "checkouts.read": {
    input: workspaceInput,
    result: checkoutInventorySchema.nullable(),
    access: "read",
  },
  "checkouts.findByRepoPath": {
    input: z.strictObject({ repoPath: z.string() }),
    result: z.array(workspaceCheckoutSchema),
    access: "read",
  },
  "checkouts.create": {
    input: z.strictObject({ checkout: workspaceCheckoutSchema.strict() }),
    /** `inserted` tells whether this call created the checkout. */
    result: z.object({ inserted: z.boolean() }),
  },
  "checkouts.forget": { input: workspaceInput, result: voidOperationResultSchema },
  "checkouts.readTrust": {
    input: workspaceInput,
    result: sharedFilesTrustRecordSchema.nullable(),
    access: "read",
  },
  /** The runner applies the change to the current record in its own transaction. */
  "checkouts.updateTrust": {
    input: z.strictObject({
      workspaceId: z.string(),
      expectedRepoPath: z.string().min(1).optional(),
      change: sharedFilesTrustChangeSchema,
    }),
    result: voidOperationResultSchema,
  },
  "checkouts.readPendingRemovalWorktree": {
    input: workspaceInput,
    result: z.string().nullable(),
    access: "read",
  },
  "checkouts.setPendingRemovalWorktree": {
    input: z.strictObject({ workspaceId: z.string(), worktreePath: z.string().nullable() }),
    result: voidOperationResultSchema,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

export const RUNNER_SETTINGS_OPERATIONS = {
  /**
   * The checkout of each workspace with the worktree bases that the runner resolves, and the
   * machine settings of each runtime kind. The server reads them only for a view that shows them.
   */
  "runnerSettings.readValues": {
    input: emptyOperationInputSchema,
    result: z.object({
      runnerId: z.string(),
      checkouts: z.array(
        checkoutInventorySchema.extend({
          defaultWorktreeBasePath: z.string(),
          effectiveWorktreeBasePath: z.string(),
        }),
      ),
      runtimes: z.array(runtimeMachineValuesSchema.extend({ runtimeKind: z.string() })),
    }),
    access: "read",
  },
  /**
   * Applies the saved settings that the runner uses, after each settings commit of the server. The
   * runner reads its own runtime machine settings again in the same step.
   */
  "runnerSettings.apply": {
    input: z.strictObject({
      autoResumeAfterUsageLimits: z.boolean(),
      /** No field keeps the value of the runner. */
      composerPredictions: z.boolean().optional(),
    }),
    result: voidOperationResultSchema,
  },
  /**
   * Saves the runner part of a reviewed settings save in one runner operation. The runner plans
   * the profile edit again with the reviewed IDs of the new profiles, and refuses the save when
   * its profiles are not the reviewed profiles. Then it saves the secrets, and in one runner store
   * transaction it writes the profiles, the machine settings of the changed runtime kinds, and the
   * checkouts. `moved` tells whether a checkout got another folder.
   */
  "runnerSettings.commitReviewed": {
    input: z.strictObject({
      profileEdit: runtimeProfileEditSchema
        .extend({
          createdProfileIds: z.array(runtimeProfileIdSchema),
          reviewedProfiles: runtimeProfilesSchema,
        })
        .optional(),
      defaults: z.record(z.string(), runtimeMachineValuesSchema.strict()),
      checkouts: z.array(
        workspaceCheckoutSchema.strict().extend({
          expectedRepoPath: z.string().min(1).optional(),
          overrides: machineEditsSchema.optional(),
        }),
      ),
    }),
    result: z.object({ moved: z.boolean() }),
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

const branchNames = z.array(z.string());

export const BRANCH_CLAIM_OPERATIONS = {
  /**
   * Records that each task owns its local branches under the branch prefix, before a change of the
   * prefix. The runner lists the branches and writes the claims in one call. A branch goes to the
   * first task in `taskIds` order whose ID it names.
   */
  "branchClaims.claimUnderPrefix": {
    input: z.strictObject({
      workspaceId: z.string(),
      repoPath: z.string(),
      taskIds: z.array(z.string()),
      branchPrefix: z.string(),
    }),
    result: voidOperationResultSchema,
  },
  "branchClaims.forgetTasks": {
    input: z.strictObject({ workspaceId: z.string(), taskIds: z.array(z.string()) }),
    result: voidOperationResultSchema,
  },
  "branchClaims.list": {
    input: workspaceInput,
    result: z.array(z.object({ taskId: z.string(), branchClaims: branchNames })),
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
