import { transferStreamSchema } from "./runner-operations/transfer-schemas";
import { browserUploadSchema } from "./browser-tab-schemas";
import { clientStreamResourceSchema } from "./runner-stream";
import {
  runnerIdSchema,
  RUNNER_SUBAGENTS_CAPABILITY,
  RUNNER_MODEL_SELECTION_CAPABILITY,
  RUNNER_MODEL_CHOICES_CAPABILITY,
  RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY,
} from "./runner-id-schemas";
import type { OdtToolSupport } from "./odt-tool-names";
import { z } from "zod";
import { hostCommandInputRecordSchema } from "./host-command-contracts";
import { HOST_CHANNEL_REPLY_SCHEMAS, hostChannelRequestIdSchema } from "./host-channel-schemas";
import {
  RUNNER_TRANSFER_CAPABILITY,
  GIT_FILE_PATCH_CAPABILITY,
  REMOTE_BROWSER_CAPABILITY,
  MEDIA_PREVIEW_CAPABILITY,
  USAGE_SOURCES_CAPABILITY,
  RUNNER_RESOURCES_CAPABILITY,
} from "./remote-host-schemas";

/**
 * The server and each runner talk through the runner protocol. It uses the frames of the host
 * channel: one JSON header, then an optional body after the first line feed. Each end of a runner
 * link sends requests to the responder of the other end and reads the answers of its own requests.
 * The answers are the answers of the host channel.
 */

/** The runner protocol version of this build. */
export const RUNNER_PROTOCOL_VERSION = 1;
export {
  RUNNER_SUBAGENTS_CAPABILITY,
  RUNNER_MODEL_SELECTION_CAPABILITY,
  RUNNER_MODEL_CHOICES_CAPABILITY,
  RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY,
};
export const RUNNER_SIDE_CHATS_CAPABILITY = "live.side_chats.v1";
/** The runner serves `git.isBranchIncluded`. */
export const RUNNER_BRANCH_INCLUDED_CAPABILITY = "git.branch_included.v1";
/** The runner serves `git.updateTargetBranch`. */
export const RUNNER_BRANCH_UPDATE_CAPABILITY = "git.branch_update.v1";
/** The runner fetches a remote target inside `worktreeStart.*` before reading its ref. */
export const RUNNER_WORKTREE_FETCH_CAPABILITY = "worktree.fetch_target.v1";
/**
 * The runner serves `taskGit.updateMergeTarget` and `taskGit.undoOutdatedMerge`, and reads
 * `localTargetBranch` of `git.mergeBranch`.
 */
export const RUNNER_MERGE_TARGET_CAPABILITY = "task_git.update_merge_target.v1";
/** The runner serves `sessionWorktree.readLeftover`. */
export const RUNNER_SESSION_LEFTOVER_CAPABILITY = "session.worktree_leftover.v1";
/** The runner checks `provedHeadOid` in `sessionWorktree.remove`. */
export const RUNNER_PROVED_REMOVAL_CAPABILITY = "session.proved_removal.v1";
export const RUNNER_DURABLE_JOURNAL = "journal.durable.v1";
export const RUNNER_STREAMS = "streams.v1";
export const RUNNER_CHECKOUTS = "checkout.manage.v1";
export const RUNNER_PLACEMENT = "placement.inspect.v1";
export const RUNNER_USAGE_HISTORIES = "usage.histories.v1";
export const RUNNER_USAGE_WINDOW = "usage.window.v1";
/** The runner reads `usage.read` without a start, from its earliest activity. */
export const RUNNER_USAGE_ALL_TIME = "usage.all_time.v1";
export const RUNNER_SIDE_CHAT_START_ID = "live.side_chat_start_id.v1";
export const RUNNER_TASK_RESTORE_CAPABILITY = "worktree.restore_task.v1";
/**
 * The runner runs the Routine tools: it asks the user to approve each change, and it sends
 * `routine.toolPrepare` and `routine.toolCommit`.
 */
export const RUNNER_ROUTINE_TOOLS_CAPABILITY = "mcp.routine_tools.v1";
/** The optional tool groups of a runner, from the capabilities that it negotiated. */
export const odtToolSupportOf = (capabilities: readonly string[]): OdtToolSupport => ({
  subagents: capabilities.includes(RUNNER_SUBAGENTS_CAPABILITY),
  routines: capabilities.includes(RUNNER_ROUTINE_TOOLS_CAPABILITY),
});
export const RUNNER_CAPABILITIES = [
  RUNNER_TRANSFER_CAPABILITY,
  RUNNER_TASK_RESTORE_CAPABILITY,
  GIT_FILE_PATCH_CAPABILITY,
  REMOTE_BROWSER_CAPABILITY,
  RUNNER_SIDE_CHATS_CAPABILITY,
  RUNNER_BRANCH_INCLUDED_CAPABILITY,
  RUNNER_BRANCH_UPDATE_CAPABILITY,
  RUNNER_WORKTREE_FETCH_CAPABILITY,
  RUNNER_MERGE_TARGET_CAPABILITY,
  RUNNER_SESSION_LEFTOVER_CAPABILITY,
  RUNNER_PROVED_REMOVAL_CAPABILITY,
  RUNNER_MODEL_SELECTION_CAPABILITY,
  RUNNER_MODEL_CHOICES_CAPABILITY,
  RUNNER_SUBAGENTS_CAPABILITY,
  RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY,
  MEDIA_PREVIEW_CAPABILITY,
  RUNNER_DURABLE_JOURNAL,
  RUNNER_STREAMS,
  RUNNER_CHECKOUTS,
  RUNNER_PLACEMENT,
  RUNNER_USAGE_WINDOW,
  RUNNER_USAGE_ALL_TIME,
  RUNNER_USAGE_HISTORIES,
  USAGE_SOURCES_CAPABILITY,
  RUNNER_RESOURCES_CAPABILITY,
  RUNNER_SIDE_CHAT_START_ID,
  RUNNER_ROUTINE_TOOLS_CAPABILITY,
] as const;
export const SOLO_USER_ID = "solo";

/** A range of runner protocol versions, both ends included. */
export const runnerProtocolRangeSchema = z
  .strictObject({
    min: z.number().int().min(1),
    max: z.number().int().min(1),
  })
  .refine((range) => range.min <= range.max, "The minimum version is above the maximum version.");
export type RunnerProtocolRange = z.infer<typeof runnerProtocolRangeSchema>;

/** The runner protocol versions that this build can use. */
export const SUPPORTED_RUNNER_PROTOCOL_VERSIONS: RunnerProtocolRange = {
  min: 1,
  max: RUNNER_PROTOCOL_VERSION,
};

/** A request of one end of a runner link to the other end. */
export const runnerChannelRequestSchema = z.discriminatedUnion("method", [
  /** The first request of a runner. The server answers with `runnerWelcomeSchema`. */
  z.strictObject({
    type: z.literal("request"),
    id: hostChannelRequestIdSchema,
    method: z.literal("runner.hello"),
    runnerId: runnerIdSchema,
    appVersion: z.string(),
    platform: z.string().min(1).optional(),
    instanceId: z.string().min(1).optional(),
    userId: z.string().min(1).optional(),
    supportedProtocolVersions: runnerProtocolRangeSchema,
    optionalCapabilities: z.array(z.string()),
  }),
  /** A runner command or a runner operation of the server, or a server request of the runner. */
  z.strictObject({
    type: z.literal("request"),
    id: hostChannelRequestIdSchema,
    method: z.literal("invoke"),
    command: z.string().min(1),
    userId: z.string().min(1).optional(),
    args: hostCommandInputRecordSchema,
    /**
     * The caller reads the `operation_event` frames of the request. Without it, the operation runs
     * without events.
     */
    events: z.literal(true).optional(),
  }),
]);
export type RunnerChannelRequestMessage = z.infer<typeof runnerChannelRequestSchema>;
type DistributiveOmit<Value, Key extends PropertyKey> = Value extends unknown
  ? Omit<Value, Key>
  : never;
/** A runner link request without its frame type and request ID. */
export type RunnerChannelRequest = DistributiveOmit<RunnerChannelRequestMessage, "type" | "id">;

export const runnerChannelCancelSchema = z.strictObject({
  type: z.literal("cancel"),
  id: hostChannelRequestIdSchema,
});

/** A message that an end of a runner link reads as input. */
export const runnerChannelInputSchema = z.union([
  runnerChannelRequestSchema,
  runnerChannelCancelSchema,
]);

/** The answer of the server to `runner.hello`. */
export const runnerWelcomeSchema = z.object({
  displayName: z.string().min(1).optional(),
  protocolVersion: z.number().int().min(1),
  serverId: z.uuid().optional(),
  appliedCursor: z.number().int().nonnegative().optional(),
  optionalCapabilities: z.array(z.string()),
});
export type RunnerWelcome = z.infer<typeof runnerWelcomeSchema>;

export const RUNNER_STREAM_COMMAND = "runner.stream";
/**
 * One link admits this number of file transfers, and the same number of terminal streams. The two
 * limits are separate, so transfers always leave room to open a terminal.
 */
export const RUNNER_STREAM_LIMIT = 32;
const mediaRange = z.strictObject({
  rootPath: z.string().min(1),
  relativePath: z.string().min(1),
  revision: z.string().min(1),
  start: z.int().nonnegative(),
  end: z.int().nonnegative(),
});
export type RunnerMediaRange = z.infer<typeof mediaRange>;
export const runnerStreamResourceSchema = z.discriminatedUnion("purpose", [
  transferStreamSchema,
  ...clientStreamResourceSchema.options,
  z.strictObject({ purpose: z.literal("terminal") }),
  z.strictObject({ purpose: z.literal("preview"), path: z.string().min(1) }),
  mediaRange.extend({ purpose: z.literal("media") }),
  z.strictObject({
    purpose: z.literal("attachment"),
    browserUpload: browserUploadSchema.optional(),
    name: z.string().trim().min(1),
    size: z.number().int().positive(),
  }),
  z.strictObject({
    purpose: z.literal("file"),
    command: z.enum([
      "local_image_read",
      "session_html_preview_read",
      "filesystem_read_text_file",
      "agent_session_read_generated_image",
    ]),
    args: hostCommandInputRecordSchema,
  }),
]);
export const runnerStreamRequestSchema = z.strictObject({
  runnerId: runnerIdSchema,
  streamId: z.uuid(),
  resource: runnerStreamResourceSchema,
});
export type RunnerStreamResource = z.infer<typeof runnerStreamResourceSchema>;
export type RunnerStreamRequest = z.infer<typeof runnerStreamRequestSchema>;

const streamHeader = z.strictObject({ streamId: z.uuid() });
export const runnerStreamSchemas = [
  streamHeader.extend({
    type: z.literal("open"),
    requestId: hostChannelRequestIdSchema,
    purpose: z.enum([
      "browser_view",
      "port",
      "terminal",
      "file",
      "preview",
      "attachment",
      "media",
      "runner_transfer",
    ]),
  }),
  streamHeader.extend({ type: z.literal("credit"), bytes: z.number().int().positive() }),
  streamHeader.extend({ type: z.literal("data") }),
  streamHeader.extend({ type: z.literal("end") }),
  streamHeader.extend({ type: z.literal("reset"), reason: z.string().min(1) }),
] as const;
export type RunnerStreamHeader = z.infer<(typeof runnerStreamSchemas)[number]>;

/**
 * The header of a message that answers a request or carries data of the other end. The answers
 * are the answers of the host channel. An `operation_event` has one event of the running request
 * `id` as its JSON body, and it comes before the answer of that request. A `host_event` has a
 * client host event envelope as its body. A `host_event_batch` frame has no body. A `start` and
 * the next `end` hold the host events of one batch of live changes of the runner. A
 * `journal_frame` has one session fact as its body. A `journal_fault` tells the server why the
 * runner cannot replay its journal, before the runner closes the link.
 */
export const runnerChannelMessageSchema = z.discriminatedUnion("type", [
  ...HOST_CHANNEL_REPLY_SCHEMAS,
  ...runnerStreamSchemas,
  z.strictObject({ type: z.literal("journal_ack"), cursor: z.number().int().nonnegative() }),
  z.strictObject({ type: z.literal("operation_event"), id: hostChannelRequestIdSchema }),
  z.strictObject({ type: z.literal("host_event") }),
  z.strictObject({ type: z.literal("host_event_batch"), boundary: z.enum(["start", "end"]) }),
  z.strictObject({
    type: z.literal("journal_frame"),
    cursor: z.number().int().min(1),
  }),
  z.strictObject({ type: z.literal("journal_fault"), message: z.string().min(1) }),
]);

/** The frame type of any message of a runner link, also of a kind that this build does not know. */
export const runnerChannelFrameTypeSchema = z.object({ type: z.string() });

/**
 * The version that both ends use: the highest version in both ranges, or null when the ranges do
 * not overlap.
 */
export const selectRunnerProtocolVersion = (
  server: RunnerProtocolRange,
  runner: RunnerProtocolRange,
): number | null => {
  const max = Math.min(server.max, runner.max);
  return max >= Math.max(server.min, runner.min) ? max : null;
};
