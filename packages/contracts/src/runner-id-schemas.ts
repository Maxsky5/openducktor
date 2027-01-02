import { serverEndpointSchema } from "./remote-host-schemas";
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

export const runnerKindSchema = z.enum(["embedded", "remote"]);
export const runnerStatusSchema = z.enum(["offline", "recovering", "online", "revoked"]);
export const runnerNameSchema = z.string().trim().min(1).max(128);
export const RUNNER_SUBAGENTS_CAPABILITY = "live.subagents.v2";
export const RUNNER_MODEL_SELECTION_CAPABILITY = "runtime.model_selection.v1";
/**
 * The runner reads its model choices with `settings.disabledModelsRead`. It also previews its models
 * without a folder.
 */
export const RUNNER_MODEL_CHOICES_CAPABILITY = "models.server_choices.v1";
/** The runner runs the tools of Workspace Session drafts and serves their release. */
export const RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY = "session.draft_tools.v1";
/** The runner creates, checks, moves, and deletes the folders of No project sessions. */
export const RUNNER_SESSION_FOLDERS_CAPABILITY = "session.folders.v1";

export const runnerSummarySchema = runnerRefSchema.extend({
  kind: runnerKindSchema,
  displayName: runnerNameSchema,
  platform: z.string().nullable(),
  appVersion: z.string().nullable(),
  status: runnerStatusSchema,
  instanceId: z.string().nullable(),
  capabilities: z.array(z.string()),
  reason: z.string().optional(),
});
export type RunnerSummary = z.infer<typeof runnerSummarySchema>;

export const runnersListResultSchema = z.strictObject({
  /** Stable identity for device preferences and draft files. */
  serverId: z.uuid().optional(),
  hostInstanceId: z.string().min(1),
  revision: z.number().int().nonnegative(),
  runners: z.array(runnerSummarySchema),
});
export type RunnersListResult = z.infer<typeof runnersListResultSchema>;

export const repositoryWorkflowSourceSchema = z.strictObject({
  runnerId: runnerIdSchema,
  revision: z.string().min(1),
});
export type RepositoryWorkflowSource = z.infer<typeof repositoryWorkflowSourceSchema>;
export const runnerTargetSchema = z.strictObject({ targetRunnerId: runnerIdSchema });
export const runnerRenameSchema = runnerTargetSchema.extend({ displayName: runnerNameSchema });
const affected = z.number().int().nonnegative();
/** What the removal of a revoked runner changes. A runtime handoff keeps one session. */
export const runnerForgetPreviewSchema = z.strictObject({
  workspaces: affected,
  tasks: affected,
  sessions: affected,
});
export type RunnerForgetPreview = z.infer<typeof runnerForgetPreviewSchema>;
export const runnerTokenCreateSchema = runnerTargetSchema.partial();
export const runnerTokenRefSchema = z.strictObject({ tokenId: z.uuid() });
const tokenExpiry = z.number().int().nonnegative();
export const runnerTokenSummarySchema = runnerTokenRefSchema.extend({
  targetRunnerId: runnerIdSchema.nullable(),
  expiresAtMs: tokenExpiry,
});
export type RunnerTokenSummary = z.infer<typeof runnerTokenSummarySchema>;
export const runnerSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const runnerTokenIssuedSchema = runnerTokenRefSchema.extend({
  serverUrl: serverEndpointSchema,
  expiresAtMs: tokenExpiry,
  token: runnerSecretSchema,
});
export type RunnerTokenIssued = z.infer<typeof runnerTokenIssuedSchema>;
export const runnerRegistrationSchema = runnerRefSchema.extend({
  serverId: z.uuid(),
  displayName: runnerNameSchema,
  platform: z.string().min(1).max(128),
  appVersion: z.string().min(1).max(128),
  /** The last fact of the runner journal. A new registration starts after it. */
  journalCursor: z.number().int().nonnegative().optional(),
});
export type RunnerRegistration = z.infer<typeof runnerRegistrationSchema>;
export const runnerCredentialSchema = runnerRefSchema.extend({
  serverId: z.uuid(),
  credential: runnerSecretSchema,
});
export type RunnerCredential = z.infer<typeof runnerCredentialSchema>;

export const runnerFailureSchema = runnerRefSchema.extend({
  kind: z.enum([
    "runner_offline",
    "runner_unknown",
    "runner_revoked",
    "runner_recovering",
    "checkout_missing",
    "runner_mismatch",
    "function_unavailable",
    "outcome_unknown",
  ]),
  message: z.string().min(1),
  nextAction: z.string().min(1),
});
export type RunnerFailure = z.infer<typeof runnerFailureSchema>;

export const checkoutBindingsSchema = <Details extends z.ZodType>(details: Details) =>
  z
    .array(runnerRefSchema.extend({ checkout: details.nullable() }))
    .refine(
      (bindings) => new Set(bindings.map(({ runnerId }) => runnerId)).size === bindings.length,
      "A workspace can have only one checkout on a runner.",
    );

export type CheckoutBinding<Details> = { runnerId: string; checkout: Details | null };

export const checkoutBinding = <Details extends { runnerId: string }>({
  runnerId,
  ...checkout
}: Details): CheckoutBinding<Omit<Details, "runnerId">> => ({ runnerId, checkout });

/** A missing selection resolves only when the workspace has one binding, including offline ones. */
export const checkoutForRunner = <Details extends object>(
  workspace: { checkouts: readonly CheckoutBinding<Details>[] } | null | undefined,
  runnerId?: string | null,
): (Details & { runnerId: string }) | null => {
  const bindings = workspace?.checkouts;
  const binding =
    runnerId == null && bindings?.length === 1
      ? bindings[0]
      : bindings?.find((item) => item.runnerId === runnerId);
  return binding?.checkout ? { ...binding.checkout, runnerId: binding.runnerId } : null;
};
