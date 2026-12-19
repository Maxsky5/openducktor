import { z } from "zod";
import { runnerIdSchema } from "./runner-id-schemas";
import {
  terminalFailureSchema,
  terminalActivitySchema,
  terminalIdSchema,
  terminalLifecycleSchema,
  terminalListFilterSchema,
  terminalSummarySchema,
  type TerminalSummary,
} from "./terminal-schemas";

export const TERMINAL_PROTOCOL_VERSION = 3 as const;
export const TERMINAL_PROTOCOL_SUBPROTOCOL = "openducktor-terminal.v3";
export const TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
export const TERMINAL_PROTOCOL_MAX_HEADER_BYTES = 64 * 1024;
export const TERMINAL_PROTOCOL_MAX_INPUT_BYTES = 64 * 1024;
export const TERMINAL_PROTOCOL_MAX_COLUMNS = 500;
export const TERMINAL_PROTOCOL_MAX_ROWS = 300;

const sequenceSchema = z.number().int().nonnegative();
const protocolBaseSchema = z.object({ version: z.literal(TERMINAL_PROTOCOL_VERSION) });
const subscriptionIdSchema = z.string().min(1).max(128);
/** A frame that names a terminal also names its runner, because terminal IDs are local to a runner. */
const terminalRefFields = { runnerId: runnerIdSchema, terminalId: terminalIdSchema };

const terminalClientMessageOptions = [
  protocolBaseSchema
    .extend({
      type: z.literal("observe_list"),
      subscriptionId: subscriptionIdSchema,
      runnerId: runnerIdSchema,
      filter: terminalListFilterSchema,
    })
    .strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("unobserve_list"),
      subscriptionId: subscriptionIdSchema,
    })
    .strict(),
  protocolBaseSchema.extend({ type: z.literal("observe_activity") }).strict(),
  protocolBaseSchema.extend({ type: z.literal("unobserve_activity") }).strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("attach"),
      ...terminalRefFields,
      lastConsumedSequence: sequenceSchema.nullable(),
    })
    .strict(),
  protocolBaseSchema.extend({ type: z.literal("input"), ...terminalRefFields }).strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("resize"),
      ...terminalRefFields,
      columns: z.number().int().min(1).max(TERMINAL_PROTOCOL_MAX_COLUMNS),
      rows: z.number().int().min(1).max(TERMINAL_PROTOCOL_MAX_ROWS),
    })
    .strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("ack"),
      ...terminalRefFields,
      sequenceEnd: sequenceSchema,
    })
    .strict(),
  protocolBaseSchema.extend({ type: z.literal("detach"), ...terminalRefFields }).strict(),
] as const;

export const terminalClientMessageSchema = z.discriminatedUnion(
  "type",
  terminalClientMessageOptions,
);
export type TerminalClientMessage = z.infer<typeof terminalClientMessageSchema>;

const terminalServerMessageOptions = [
  z.compile(
    protocolBaseSchema
      .extend({
        type: z.literal("output"),
        ...terminalRefFields,
        sequenceStart: sequenceSchema,
        sequenceEnd: sequenceSchema,
        replay: z.boolean(),
      })
      .strict()
      .superRefine((message, context) => {
        if (message.sequenceEnd <= message.sequenceStart) {
          context.addIssue({
            code: "custom",
            message: "sequenceEnd must be greater than sequenceStart",
            path: ["sequenceEnd"],
          });
        }
      }),
  ),
  protocolBaseSchema
    .extend({
      type: z.literal("list_snapshot_start"),
      subscriptionId: subscriptionIdSchema,
      hostInstanceId: z.string().min(1),
      revision: sequenceSchema,
    })
    .strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("list_snapshot_end"),
      subscriptionId: subscriptionIdSchema,
    })
    .strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("list_updated"),
      subscriptionId: subscriptionIdSchema,
      revision: sequenceSchema,
    })
    .strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("list_removed"),
      subscriptionId: subscriptionIdSchema,
      revision: sequenceSchema,
      ...terminalRefFields,
    })
    .strict(),
  protocolBaseSchema.extend({ type: z.literal("activity_snapshot_start") }).strict(),
  protocolBaseSchema.extend({ type: z.literal("activity_snapshot_end") }).strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("activity_updated"),
      runnerId: runnerIdSchema,
      activity: terminalActivitySchema,
    })
    .strict(),
  protocolBaseSchema.extend({ type: z.literal("activity_removed"), ...terminalRefFields }).strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("snapshot"),
      ...terminalRefFields,
      earliestRetainedSequence: sequenceSchema,
      snapshotSequenceEnd: sequenceSchema,
      lifecycle: terminalLifecycleSchema,
      title: z.string().min(1),
      complete: z.boolean(),
    })
    .strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("screen_restore"),
      ...terminalRefFields,
      sequenceEnd: sequenceSchema,
      columns: z.number().int().min(1).max(TERMINAL_PROTOCOL_MAX_COLUMNS),
      rows: z.number().int().min(1).max(TERMINAL_PROTOCOL_MAX_ROWS),
      precedingJoinState: z.number().int(),
    })
    .strict(),
  protocolBaseSchema
    .extend({
      type: z.literal("lifecycle"),
      ...terminalRefFields,
      lifecycle: terminalLifecycleSchema,
      finalSequence: sequenceSchema.optional(),
      exitCode: z.number().int().nullable().optional(),
      signal: z.string().min(1).nullable().optional(),
    })
    .strict(),
  protocolBaseSchema.extend({ type: z.literal("output_overflow"), ...terminalRefFields }).strict(),
  protocolBaseSchema
    .extend({ type: z.literal("title"), ...terminalRefFields, title: z.string().min(1) })
    .strict(),
  protocolBaseSchema
    .extend({ type: z.literal("terminal_forgotten"), ...terminalRefFields })
    .strict(),
  z.compile(
    protocolBaseSchema
      .extend({
        type: z.literal("protocol_error"),
        runnerId: runnerIdSchema.optional(),
        terminalId: terminalIdSchema.optional(),
        failure: terminalFailureSchema,
      })
      .strict()
      .superRefine((message, context) => {
        if ((message.runnerId === undefined) !== (message.terminalId === undefined)) {
          context.addIssue({
            code: "custom",
            message:
              "A terminal protocol error names both the runner and the terminal, or neither.",
            path: ["runnerId"],
          });
        }
      }),
  ),
] as const;

export const terminalServerMessageSchema = z.discriminatedUnion(
  "type",
  terminalServerMessageOptions,
);
export type TerminalServerMessage = z.infer<typeof terminalServerMessageSchema>;
export type TerminalListMessage = Extract<
  TerminalServerMessage,
  {
    type: "list_snapshot_start" | "list_snapshot_end" | "list_updated" | "list_removed";
  }
>;
export type TerminalActivityMessage = Extract<
  TerminalServerMessage,
  {
    type:
      | "activity_snapshot_start"
      | "activity_snapshot_end"
      | "activity_updated"
      | "activity_removed";
  }
>;
export type TerminalProtocolMessage = TerminalClientMessage | TerminalServerMessage;

const terminalProtocolMessageSchema = z.compile(
  z.discriminatedUnion("type", [...terminalServerMessageOptions, ...terminalClientMessageOptions]),
);

export const isTerminalClientMessage = (
  message: TerminalProtocolMessage,
): message is TerminalClientMessage =>
  message.type === "observe_activity" ||
  message.type === "unobserve_activity" ||
  message.type === "observe_list" ||
  message.type === "unobserve_list" ||
  message.type === "attach" ||
  message.type === "input" ||
  message.type === "resize" ||
  message.type === "ack" ||
  message.type === "detach";

const terminalProtocolHeaderSchema = z.compile(
  z
    .object({
      message: terminalProtocolMessageSchema,
      payloadLength: z.number().int().nonnegative(),
    })
    .strict(),
);

export type TerminalProtocolFrame = {
  message: TerminalProtocolMessage;
  payload: Uint8Array;
};

const assertPayloadContract = (message: TerminalProtocolMessage, payloadLength: number): void => {
  const requiresPayload =
    message.type === "input" ||
    message.type === "output" ||
    message.type === "screen_restore" ||
    message.type === "list_updated";
  if (requiresPayload && payloadLength === 0) {
    throw new Error(`Terminal ${message.type} frame requires a non-empty binary payload.`);
  }
  if (!requiresPayload && payloadLength !== 0) {
    throw new Error(`Terminal ${message.type} frame does not accept a binary payload.`);
  }
  if (message.type === "input" && payloadLength > TERMINAL_PROTOCOL_MAX_INPUT_BYTES) {
    throw new Error("Terminal input frame exceeds the 64 KiB input limit.");
  }
  if (message.type === "output" && message.sequenceEnd - message.sequenceStart !== payloadLength) {
    throw new Error("Terminal output sequence range must equal its binary payload length.");
  }
};

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

/** List metadata can include retained Action output, so it belongs in the bounded frame body. */
export const encodeTerminalListSummary = (summary: TerminalSummary): Uint8Array =>
  utf8Encoder.encode(JSON.stringify(terminalSummarySchema.parse(summary)));

export const decodeTerminalListSummary = (payload: Uint8Array): TerminalSummary =>
  terminalSummarySchema.parse(JSON.parse(utf8Decoder.decode(payload)));

export const encodeTerminalProtocolFrame = ({
  message,
  payload,
}: TerminalProtocolFrame): Uint8Array => {
  const parsedMessage = terminalProtocolMessageSchema.parse(message);
  assertPayloadContract(parsedMessage, payload.byteLength);
  const headerBytes = utf8Encoder.encode(
    JSON.stringify({ message: parsedMessage, payloadLength: payload.byteLength }),
  );
  if (headerBytes.byteLength > TERMINAL_PROTOCOL_MAX_HEADER_BYTES) {
    throw new Error("Terminal protocol header exceeds the 64 KiB header limit.");
  }
  const frameLength = 4 + headerBytes.byteLength + payload.byteLength;
  if (frameLength > TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES) {
    throw new Error("Terminal protocol frame exceeds the 8 MiB message limit.");
  }
  const frame = new Uint8Array(frameLength);
  const headerLength = headerBytes.byteLength;
  frame[0] = (headerLength >>> 24) & 0xff;
  frame[1] = (headerLength >>> 16) & 0xff;
  frame[2] = (headerLength >>> 8) & 0xff;
  frame[3] = headerLength & 0xff;
  frame.set(headerBytes, 4);
  frame.set(payload, 4 + headerLength);
  return frame;
};

export const decodeTerminalProtocolFrame = (frame: Uint8Array): TerminalProtocolFrame => {
  if (frame.byteLength > TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES) {
    throw new Error("Terminal protocol frame exceeds the 8 MiB message limit.");
  }
  if (frame.byteLength < 4) {
    throw new Error("Terminal protocol frame is missing its header length.");
  }
  const headerLength = ((frame[0]! << 24) | (frame[1]! << 16) | (frame[2]! << 8) | frame[3]!) >>> 0;
  if (headerLength === 0 || headerLength > TERMINAL_PROTOCOL_MAX_HEADER_BYTES) {
    throw new Error("Terminal protocol header length is invalid.");
  }
  const payloadOffset = 4 + headerLength;
  if (payloadOffset > frame.byteLength) {
    throw new Error("Terminal protocol frame header is truncated.");
  }
  const headerText = utf8Decoder.decode(frame.subarray(4, payloadOffset));
  const header = terminalProtocolHeaderSchema.parse(JSON.parse(headerText));
  const payload = frame.slice(payloadOffset);
  if (payload.byteLength !== header.payloadLength) {
    throw new Error("Terminal protocol payload length does not match its header.");
  }
  assertPayloadContract(header.message, payload.byteLength);
  return { message: header.message, payload };
};
