import { z } from "zod";
import { hostCommandInputRecordSchema } from "./host-command-contracts";
import { HOST_CHANNEL_REPLY_SCHEMAS, hostChannelRequestIdSchema } from "./host-channel-schemas";
import { runnerIdSchema } from "./runner-id-schemas";

/**
 * The server and each runner talk through the runner protocol. It uses the frames of the host
 * channel: one JSON header, then an optional body after the first line feed. Each end of a runner
 * link sends requests to the responder of the other end and reads the answers of its own requests.
 * The answers are the answers of the host channel.
 */

/** The runner protocol version of this build. */
export const RUNNER_PROTOCOL_VERSION = 1;
export const RUNNER_SUBAGENTS_CAPABILITY = "live.subagents.v1";
export const RUNNER_MODEL_SELECTION_CAPABILITY = "runtime.model_selection.v1";
export const RUNNER_SIDE_CHATS_CAPABILITY = "live.side_chats.v1";
/** The runner runs the tools of Workspace Session drafts and serves their release. */
export const RUNNER_SESSION_DRAFT_TOOLS_CAPABILITY = "session.draft_tools.v1";
/** The runner serves `git.isBranchIncluded`. */
export const RUNNER_BRANCH_INCLUDED_CAPABILITY = "git.branch_included.v1";
/** The runner serves `sessionWorktree.readLeftover`. */
export const RUNNER_SESSION_LEFTOVER_CAPABILITY = "session.worktree_leftover.v1";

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
    supportedProtocolVersions: runnerProtocolRangeSchema,
    optionalCapabilities: z.array(z.string()),
  }),
  /** A runner command or a runner operation of the server, or a server request of the runner. */
  z.strictObject({
    type: z.literal("request"),
    id: hostChannelRequestIdSchema,
    method: z.literal("invoke"),
    command: z.string().min(1),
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
export type RunnerChannelInput = z.infer<typeof runnerChannelInputSchema>;

/** The answer of the server to `runner.hello`. */
export const runnerWelcomeSchema = z.object({
  protocolVersion: z.number().int().min(1),
  optionalCapabilities: z.array(z.string()),
});
export type RunnerWelcome = z.infer<typeof runnerWelcomeSchema>;

/**
 * The header of a message that answers a request or carries data of the other end. The answers
 * are the answers of the host channel. An `operation_event` has one event of the running request
 * `id` as its JSON body, and it comes before the answer of that request. A `host_event` has a
 * client host event envelope as its body. A `host_event_batch` frame has no body. A `start` and
 * the next `end` hold the host events of one batch of live changes of the runner. A
 * `journal_frame` has one session fact as its body.
 */
export const runnerChannelMessageSchema = z.discriminatedUnion("type", [
  ...HOST_CHANNEL_REPLY_SCHEMAS,
  z.strictObject({ type: z.literal("operation_event"), id: hostChannelRequestIdSchema }),
  z.strictObject({ type: z.literal("host_event") }),
  z.strictObject({ type: z.literal("host_event_batch"), boundary: z.enum(["start", "end"]) }),
  z.strictObject({
    type: z.literal("journal_frame"),
    cursor: z.number().int().min(1),
  }),
]);
export type RunnerChannelMessage = z.infer<typeof runnerChannelMessageSchema>;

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
