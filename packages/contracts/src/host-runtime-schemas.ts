import { workspaceIdSchema } from "./workspace-id-schemas";
import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import { runtimeKindSchema } from "./agent-runtime-schemas";
import { agentSessionLiveRefSchema } from "./agent-session-schemas";
import { agentSessionActivitySchema } from "./agent-session-live-schemas";
import { workspaceRecordSchema } from "./git-schemas";
import { runtimeProfileIdSchema } from "./runtime-profile-schemas";
import { isoTimestampSchema } from "./string-schemas";

const nonEmptyStringSchema = z.string().trim().min(1);

export const hostRuntimeLifecycleStateSchema = z.enum([
  "disabled",
  "starting",
  "ready",
  "restarting",
  "stopping",
  "error",
]);
export type HostRuntimeLifecycleState = z.infer<typeof hostRuntimeLifecycleStateSchema>;

export const hostRuntimeLifecycleTriggerSchema = z.enum([
  "host_startup",
  "restart",
  "settings",
  "crash",
  "shutdown",
]);
export type HostRuntimeLifecycleTrigger = z.infer<typeof hostRuntimeLifecycleTriggerSchema>;

export const hostRuntimeFailurePhaseSchema = z.enum(["configuration", "start", "run", "stop"]);
export type HostRuntimeFailurePhase = z.infer<typeof hostRuntimeFailurePhaseSchema>;

export const hostRuntimeFailureSchema = z
  .object({
    trigger: hostRuntimeLifecycleTriggerSchema,
    phase: hostRuntimeFailurePhaseSchema,
    message: nonEmptyStringSchema,
    nextAction: nonEmptyStringSchema,
    occurredAt: isoTimestampSchema,
  })
  .strict();
export type HostRuntimeFailure = z.infer<typeof hostRuntimeFailureSchema>;

/** Current state of the one shared runtime of a kind in this host. */
export const hostRuntimeStatusSchema = z
  .object({
    kind: runtimeKindSchema,
    antigravitySessionFork: z.boolean().optional(),
    enabled: z.boolean(),
    configuredExecutablePath: z.string(),
    effectiveExecutablePath: z.string().nullable(),
    version: z.string().nullable(),
    state: hostRuntimeLifecycleStateSchema,
    trigger: hostRuntimeLifecycleTriggerSchema.nullable(),
    runtimeId: z.string().nullable(),
    startedAt: isoTimestampSchema.nullable(),
    updatedAt: isoTimestampSchema,
    failure: hostRuntimeFailureSchema.nullable(),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type HostRuntimeStatus = z.infer<typeof hostRuntimeStatusSchema>;

/**
 * State of the OpenDucktor MCP host bridge. The host starts it once at startup and does not retry a
 * failed start. `failure` gives the cause and the next action.
 */
export const hostMcpBridgeStatusSchema = z
  .object({
    state: z.enum(["starting", "ready", "failed"]),
    hostUrl: z.string().nullable(),
    failure: z.string().nullable(),
    updatedAt: isoTimestampSchema,
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type HostMcpBridgeStatus = z.infer<typeof hostMcpBridgeStatusSchema>;

/** One entry for each runtime profile, including removed profiles, in `hostRuntimeSnapshot.runtimeProfiles`. */
export const runtimeProfileEntrySchema = z.strictObject({
  id: runtimeProfileIdSchema,
  runtimeKind: runtimeKindSchema,
  name: z.string(),
  removed: z.boolean(),
  revision: z.number().int().nonnegative(),
  status: hostRuntimeStatusSchema.nullable(),
});
export type RuntimeProfileEntry = z.infer<typeof runtimeProfileEntrySchema>;

export const hostRuntimeSnapshotSchema = z
  .object({
    hostInstanceId: nonEmptyStringSchema,
    runtimes: z.array(hostRuntimeStatusSchema),
    runtimeProfiles: z.array(runtimeProfileEntrySchema).optional(),
    mcpBridge: hostMcpBridgeStatusSchema,
  })
  .strict();
export type HostRuntimeSnapshot = z.infer<typeof hostRuntimeSnapshotSchema>;

export const hostRuntimeChangedEventSchema = z
  .object({
    type: z.literal("runtime_changed"),
    runnerId: z.uuid().optional(),
    hostInstanceId: nonEmptyStringSchema,
    status: hostRuntimeStatusSchema,
  })
  .strict();
export type HostRuntimeChangedEvent = z.infer<typeof hostRuntimeChangedEventSchema>;

export const hostRuntimeProfileChangedEventSchema = z.strictObject({
  type: z.literal("runtime_profile_changed"),
  runnerId: z.uuid().optional(),
  hostInstanceId: nonEmptyStringSchema,
  profile: runtimeProfileEntrySchema,
});
export type HostRuntimeProfileChangedEvent = z.infer<typeof hostRuntimeProfileChangedEventSchema>;

/** Live sessions of these kinds or profiles changed. An open restart or settings review reads its impact again. */
export const hostRuntimeImpactChangedEventSchema = z
  .object({
    type: z.literal("runtime_impact_changed"),
    runnerId: z.uuid().optional(),
    runtimeKinds: z.array(runtimeKindSchema).min(1),
    runtimeProfileIds: z.array(runtimeProfileIdSchema).min(1).optional(),
  })
  .strict();
export type HostRuntimeImpactChangedEvent = z.infer<typeof hostRuntimeImpactChangedEventSchema>;

export const hostMcpBridgeChangedEventSchema = z
  .object({
    type: z.literal("mcp_bridge_changed"),
    runnerId: z.uuid().optional(),
    hostInstanceId: nonEmptyStringSchema,
    status: hostMcpBridgeStatusSchema,
  })
  .strict();
export type HostMcpBridgeChangedEvent = z.infer<typeof hostMcpBridgeChangedEventSchema>;

export const hostRuntimeEventSchema = z.discriminatedUnion("type", [
  hostRuntimeChangedEventSchema,
  hostRuntimeProfileChangedEventSchema,
  hostRuntimeImpactChangedEventSchema,
  hostMcpBridgeChangedEventSchema,
]);
export type HostRuntimeEvent = z.infer<typeof hostRuntimeEventSchema>;

export const runtimeLifecycleEffectSchema = z.enum(["restart", "start", "stop", "replace"]);
export type RuntimeLifecycleEffect = z.infer<typeof runtimeLifecycleEffectSchema>;

export const runtimeLifecycleKindImpactSchema = z
  .object({
    kind: runtimeKindSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    runtimeId: z.string().nullable(),
    effect: runtimeLifecycleEffectSchema,
    oldExecutablePath: z.string().nullable(),
    newExecutablePath: z.string().nullable(),
  })
  .strict();
export type RuntimeLifecycleKindImpact = z.infer<typeof runtimeLifecycleKindImpactSchema>;

export const runtimeLifecycleSessionImpactSchema = z
  .object({
    ref: agentSessionLiveRefSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    title: nonEmptyStringSchema,
    activity: agentSessionActivitySchema,
    pendingInputCount: z.number().int().nonnegative(),
    /** The session has no reply and waits on background tasks. */
    waitingOnBackground: z.literal(true).optional(),
    executionEpisodeId: nonEmptyStringSchema.optional(),
    parentExternalSessionId: nonEmptyStringSchema.optional(),
  })
  .strict();
export type RuntimeLifecycleSessionImpact = z.infer<typeof runtimeLifecycleSessionImpactSchema>;

export const runtimeLifecycleWorkspaceImpactSchema = z
  .object({
    runnerId: runnerIdSchema,
    workspaceId: workspaceIdSchema,
    workspaceName: z.string().nullable(),
    sessions: z.array(runtimeLifecycleSessionImpactSchema),
  })
  .strict();
export type RuntimeLifecycleWorkspaceImpact = z.infer<typeof runtimeLifecycleWorkspaceImpactSchema>;

/** Live work that a lifecycle action stops. `confirmation` binds a later action to this review. */
export const runtimeLifecycleImpactSchema = z
  .object({
    kinds: z.array(runtimeLifecycleKindImpactSchema),
    workspaces: z.array(runtimeLifecycleWorkspaceImpactSchema),
    confirmation: nonEmptyStringSchema,
  })
  .strict();
export type RuntimeLifecycleImpact = z.infer<typeof runtimeLifecycleImpactSchema>;

export const runtimeKindInputSchema = z
  .object({
    runnerId: runnerIdSchema,
    runtimeKind: runtimeKindSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
  })
  .strict();
export type RuntimeKindInput = z.infer<typeof runtimeKindInputSchema>;

export const runtimeRestartInputSchema = z
  .object({
    runnerId: runnerIdSchema,
    runtimeKind: runtimeKindSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    confirmation: nonEmptyStringSchema,
  })
  .strict();
export type RuntimeRestartInput = z.infer<typeof runtimeRestartInputSchema>;

export const runtimeRestartResultSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("completed"), status: hostRuntimeStatusSchema }).strict(),
  z.object({ type: z.literal("failed"), status: hostRuntimeStatusSchema }).strict(),
  z.object({ type: z.literal("impact_changed"), impact: runtimeLifecycleImpactSchema }).strict(),
]);
export type RuntimeRestartResult = z.infer<typeof runtimeRestartResultSchema>;

/** Saved session impact for a removed profile or a profile whose login folder changes. */
export const runtimeProfileSavedSessionImpactSchema = z.strictObject({
  runtimeProfileId: runtimeProfileIdSchema,
  runtimeKind: runtimeKindSchema,
  profileName: z.string(),
  reason: z.enum(["remove", "login_folder_changed"]),
  savedSessionCount: z.number().int().nonnegative(),
});
export type RuntimeProfileSavedSessionImpact = z.infer<
  typeof runtimeProfileSavedSessionImpactSchema
>;

/** `impact` is null when the save changes no runtime lifecycle. */
export const settingsSnapshotRuntimePreviewSchema = z
  .object({
    impact: runtimeLifecycleImpactSchema.nullable(),
    profileSessionImpacts: z.array(runtimeProfileSavedSessionImpactSchema).optional(),
  })
  .strict();
export type SettingsSnapshotRuntimePreview = z.infer<typeof settingsSnapshotRuntimePreviewSchema>;

export const runtimeSettingsApplicationSchema = z
  .object({
    kind: runtimeKindSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    effect: runtimeLifecycleEffectSchema,
    outcome: z.enum(["applied", "failed"]),
    message: z.string().nullable(),
  })
  .strict();
export type RuntimeSettingsApplication = z.infer<typeof runtimeSettingsApplicationSchema>;

export const settingsSnapshotSaveResultSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("saved"),
      shared: z.enum(["unchanged", "saved"]),
      preferences: z.enum(["unchanged", "saved"]),
      workspaces: z.array(workspaceRecordSchema),
      runtimeApplications: z.array(runtimeSettingsApplicationSchema),
      usageRefreshError: z.string().min(1).optional(),
    })
    .strict(),
  z.strictObject({
    type: z.literal("partial"),
    shared: z.literal("saved"),
    preferences: z.strictObject({ message: z.string().min(1) }),
    workspaces: z.array(workspaceRecordSchema),
    runtimeApplications: z.array(runtimeSettingsApplicationSchema),
    usageRefreshError: z.string().min(1).optional(),
  }),
  z
    .object({
      type: z.literal("runtime_impact_changed"),
      runnerId: z.uuid().optional(),
      impact: runtimeLifecycleImpactSchema,
    })
    .strict(),
]);
export type SettingsSnapshotSaveResult = z.infer<typeof settingsSnapshotSaveResultSchema>;
