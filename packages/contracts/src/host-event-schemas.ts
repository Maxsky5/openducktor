import { transferSnapshotSchema } from "./runner-transfer-schemas";
import { runnerIdSchema, runnersListResultSchema } from "./runner-id-schemas";
import { backgroundOperationProgressEventSchema } from "./background-operation-schemas";
import { agentModelFavoritesSchema } from "./config-schemas";
import { modelSettingsSchema } from "./model-settings-schemas";
import { z } from "zod";
import { sessionStartupProgressEventSchema } from "./session-startup-schemas";
import {
  agentSessionLiveEnvelopeSchema,
  type AgentSessionLiveEnvelope,
} from "./agent-session-live-schemas";
import { autopilotRunEventSchema } from "./autopilot-schemas";
import { browserHostEventSchema } from "./browser-tab-schemas";
import { azureDevOpsConnectionStateSchema } from "./azure-devops-schemas";
import { hostRuntimeEventSchema } from "./host-runtime-schemas";
import { taskMergeStatusSnapshotSchema } from "./task-merge-status-schemas";
import { branchAutoUpdateSnapshotSchema } from "./branch-auto-update-schemas";
import { usageIndexProgressSchema } from "./usage-schemas";
import { workspaceSessionSchema } from "./workspace-session-schemas";
import { routinesChangedSchema } from "./routine-schemas";

/**
 * A change of the workflow library. `draft` changes only one draft. It names the workflow ID that
 * the write addressed and the update time of the new draft. A write that renames the workflow
 * keeps the ID from before the rename. `commit` changes anything else. An older host sends `{}`
 * for each change.
 */
const workflowLibraryChangedPayloadSchema = z.union([
  z.strictObject({ scope: z.literal("commit").optional() }),
  z.strictObject({
    scope: z.literal("draft"),
    workflowId: z.string().min(1),
    draftUpdatedAtMs: z.number().int().nonnegative(),
  }),
]);

/** The draft write that a `draft` change of the workflow library names. */
export type WorkflowDraftWrite = {
  readonly workflowId: string;
  readonly draftUpdatedAtMs: number;
};

export const hostEventEnvelopeSchema = z.discriminatedUnion("channel", [
  z.strictObject({
    channel: z.literal("openducktor://runner-transfers-updated"),
    payload: transferSnapshotSchema,
  }),
  z.strictObject({
    channel: z.literal("openducktor://runners-changed"),
    payload: runnersListResultSchema.extend({ bindingsChanged: z.boolean().optional() }),
  }),
  z.strictObject({
    channel: z.literal("openducktor://model-favorites-changed"),
    payload: z.strictObject({
      runnerId: runnerIdSchema,
      favorites: agentModelFavoritesSchema.optional(),
    }),
  }),
  z.strictObject({
    channel: z.literal("openducktor://model-settings-changed"),
    payload: modelSettingsSchema,
  }),
  sessionStartupProgressEventSchema,
  backgroundOperationProgressEventSchema,
  z.strictObject({
    channel: z.literal("openducktor://browser-event"),
    payload: browserHostEventSchema,
  }),
  z.strictObject({
    channel: z.literal("openducktor://workspace-provider-setup-updated"),
    payload: z.strictObject({
      setupId: z.string().uuid(),
      runnerId: runnerIdSchema,
      repoPath: z.string().min(1),
      revision: z.number().int().nonnegative(),
      configurationFingerprint: z.string().min(1),
      attemptId: z.string().uuid(),
      state: azureDevOpsConnectionStateSchema,
    }),
  }),
  z.strictObject({
    channel: z.literal("openducktor://runtime-changed"),
    payload: hostRuntimeEventSchema,
  }),
  /** A change of the workflow library: a draft write, a publication, a move, an availability, or a role. */
  z.strictObject({
    channel: z.literal("openducktor://workflow-library-changed"),
    payload: workflowLibraryChangedPayloadSchema,
  }),
  z.strictObject({
    channel: z.literal("openducktor://task-merge-status-updated"),
    payload: taskMergeStatusSnapshotSchema,
  }),
  /** All results of a workspace, after each result and each removal of a result. */
  z.strictObject({
    channel: z.literal("openducktor://branch-auto-update-updated"),
    payload: branchAutoUpdateSnapshotSchema,
  }),
  z.strictObject({
    channel: z.literal("openducktor://usage-index-progress"),
    payload: usageIndexProgressSchema,
  }),
  z.strictObject({
    channel: z.literal("openducktor://azure-devops-connection-updated"),
    payload: z.strictObject({
      workspaceId: z.string().min(1),
      providerId: z.literal("azure_devops"),
      configurationFingerprint: z.string().min(1),
      attemptId: z.string().uuid(),
      state: azureDevOpsConnectionStateSchema,
    }),
  }),
  z.strictObject({
    channel: z.literal("openducktor://workspace-session-updated"),
    payload: z.strictObject({ workspaceId: z.string().min(1), session: workspaceSessionSchema }),
  }),
  z.strictObject({
    channel: z.literal("openducktor://routines-changed"),
    payload: routinesChangedSchema,
  }),
  z
    .object({
      channel: z.literal("openducktor://run-event"),
      payload: z.union([
        autopilotRunEventSchema,
        z.strictObject({ type: z.literal("keyboard_shortcuts_saved") }),
      ]),
    })
    .strict(),
  z
    .object({
      channel: z.literal("openducktor://agent-session-live-event"),
      payload: agentSessionLiveEnvelopeSchema,
    })
    .strict(),
]);

export type HostEventEnvelope = z.output<typeof hostEventEnvelopeSchema>;
export type HostEventChannel = HostEventEnvelope["channel"];
export type HostEventWireEnvelope = z.input<typeof hostEventEnvelopeSchema>;
export type HostEventEnvelopeFor<Channel extends HostEventChannel> = Extract<
  HostEventEnvelope,
  { channel: Channel }
>;
export type HostEventPayload<Channel extends HostEventChannel> =
  HostEventEnvelopeFor<Channel>["payload"];

export const BROWSER_EVENT_STREAM_NAME = "browser";
export const STARTUP_EVENT_STREAM_NAME = "startup";
export const BACKGROUND_OPERATION_EVENT_STREAM_NAME = "background-operation";
/** Usage progress has its own replay buffer, so a long first read cannot evict other events. */
export const USAGE_EVENT_STREAM_NAME = "usage";

/** The checkout of a workspace on one runner, which names a live session stream. */
export type LiveSessionStreamScope = { runnerId: string; workspaceId: string };

export const liveSessionStreamEventName = ({
  runnerId,
  workspaceId,
}: LiveSessionStreamScope): string =>
  `agent-session-live:${JSON.stringify([runnerId, workspaceId])}`;

const liveScopeOf = ({
  runnerId,
  workspaceId,
}: LiveSessionStreamScope): LiveSessionStreamScope => ({
  runnerId,
  workspaceId,
});

/** The live stream of an envelope: the checkout of the workspace of its session. */
export const agentSessionLiveEnvelopeScope = (
  envelope: AgentSessionLiveEnvelope,
): LiveSessionStreamScope => {
  switch (envelope.type) {
    case "session_operation_updated":
      return liveScopeOf(envelope.observation.ref);
    case "submission_acknowledged":
      return liveScopeOf(envelope.acknowledgement.ref);
    case "task_completion_updated":
      return liveScopeOf(envelope.observation);
    case "subagent_link_changed":
    case "subagent_run_changed":
    case "side_chat_record_changed":
    case "session_snooze_changed":
    case "task_session_records_updated":
    case "snapshot":
    case "fault":
      return liveScopeOf(envelope);
    case "session_upsert":
      return liveScopeOf(envelope.session.ref);
    case "session_removed":
    case "usage_limit_auto_resume_updated":
      return liveScopeOf(envelope.ref);
    case "transcript_event":
      return liveScopeOf(envelope.event.sessionRef);
    case "message_queue_updated":
      return liveScopeOf(envelope.queue.target);
    case "catalog_invalidated":
    case "runtime_notice":
    case "slash_command_catalog_updated":
    case "runtime_catalog_partial":
      return liveScopeOf(envelope.scope);
  }
};

/** The host keeps a replay buffer per name. Clients can select an event by name before parsing it. */
export const hostEventStreamEventName = (envelope: HostEventEnvelope): string => {
  switch (envelope.channel) {
    case "openducktor://agent-session-live-event":
      return liveSessionStreamEventName(agentSessionLiveEnvelopeScope(envelope.payload));
    case "openducktor://browser-event":
      return BROWSER_EVENT_STREAM_NAME;
    case "openducktor://background-operation-progress":
      return BACKGROUND_OPERATION_EVENT_STREAM_NAME;
    case "openducktor://session-startup-progress":
      return STARTUP_EVENT_STREAM_NAME;
    case "openducktor://usage-index-progress":
      return USAGE_EVENT_STREAM_NAME;
    default:
      return "message";
  }
};

const hostEventChannelSet = new Set<string>(
  hostEventEnvelopeSchema.options.map((option) => option.shape.channel.value),
);

export const isHostEventChannel = (value: string): value is HostEventChannel =>
  hostEventChannelSet.has(value);

export const parseHostEventChannel = (value: string): HostEventChannel => {
  if (isHostEventChannel(value)) {
    return value;
  }

  throw new Error(`Unknown OpenDucktor host event channel: ${value}`);
};

export const parseHostEventEnvelope = (value: HostEventWireEnvelope): HostEventEnvelope => {
  const parsed = hostEventEnvelopeSchema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }

  throw new Error("Invalid OpenDucktor host event envelope.", { cause: parsed.error });
};
