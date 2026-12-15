import { z } from "zod";
import { odtToolWorkspaceIdSchema } from "./odt-tool-workspace-id-schema";
import {
  SESSION_DIRECTORY_MAX_LIMIT,
  SESSION_DIRECTORY_QUERY_MAX_LENGTH,
  sessionDirectoryModelSchema,
  sessionDirectoryStatusSchema,
} from "./session-directory-schemas";
import { knownRuntimeKindSchema } from "./runtime-kind-schemas";

/** Lists the sessions of the workspace. */
export const ODT_LIST_SESSIONS_TOOL_NAME = "odt_list_sessions" as const;
/** Reads the messages of one session. */
export const ODT_READ_SESSION_TOOL_NAME = "odt_read_session" as const;
/** Sends a message to another session. */
export const ODT_SEND_SESSION_MESSAGE_TOOL_NAME = "odt_send_session_message" as const;
/** Waits for the turn that handles a sent message. */
export const ODT_WAIT_SESSION_REPLY_TOOL_NAME = "odt_wait_session_reply" as const;

export const ODT_SESSION_TOOL_NAMES = [
  ODT_LIST_SESSIONS_TOOL_NAME,
  ODT_READ_SESSION_TOOL_NAME,
  ODT_SEND_SESSION_MESSAGE_TOOL_NAME,
  ODT_WAIT_SESSION_REPLY_TOOL_NAME,
] as const;
export type OdtSessionToolName = (typeof ODT_SESSION_TOOL_NAMES)[number];

/** Session tools that change nothing. */
export const ODT_SESSION_READ_TOOL_NAMES = [
  ODT_LIST_SESSIONS_TOOL_NAME,
  ODT_READ_SESSION_TOOL_NAME,
  ODT_WAIT_SESSION_REPLY_TOOL_NAME,
] as const satisfies readonly OdtSessionToolName[];

const SESSION_TOOL_NAMES: ReadonlySet<string> = new Set(ODT_SESSION_TOOL_NAMES);
export const isOdtSessionToolName = (name: string): name is OdtSessionToolName =>
  SESSION_TOOL_NAMES.has(name);

export const SESSION_READ_DEFAULT_LIMIT = 10;
export const SESSION_READ_DEFAULT_MAX_CHARS = 500;
export const SESSION_READ_MAX_CHARS = 20_000;
/** The UTF-8 size limit of a read result. */
export const SESSION_READ_MAX_RESULT_BYTES = 30_000;
export const SESSION_MESSAGE_MAX_LENGTH = 120_000;
/** How long one wait call waits for a reply. */
export const SESSION_WAIT_TIMEOUT_MS = 30_000;
/** The length of a reply that a wait returns. A longer reply is cut, and a read gets the rest. */
export const SESSION_WAIT_REPLY_MAX_CHARS = 4_000;

const sessionInputSchema = z
  .string()
  .trim()
  .min(1)
  .describe("Session link, or a session ID of this workspace.");

const pageLimitSchema = z
  .number()
  .int()
  .min(1)
  .max(SESSION_DIRECTORY_MAX_LIMIT)
  .default(SESSION_READ_DEFAULT_LIMIT);

export const ListSessionsInputSchema = z.strictObject({
  workspaceId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("From odt_list_workspaces. Default: this workspace."),
  query: z
    .string()
    .trim()
    .min(1)
    .max(SESSION_DIRECTORY_QUERY_MAX_LENGTH)
    .optional()
    .describe("Text of the title or the task ID."),
  taskId: z.string().trim().min(1).optional(),
  includeArchived: z.boolean().optional().describe("Also list archived chats."),
  cursor: z.string().min(1).optional(),
  limit: pageLimitSchema,
});
export type ListSessionsInput = z.infer<typeof ListSessionsInputSchema>;

export const ReadSessionInputSchema = z.strictObject({
  workspaceId: odtToolWorkspaceIdSchema,
  session: sessionInputSchema,
  beforePosition: z.number().int().min(0).optional(),
  afterPosition: z.number().int().min(-1).optional(),
  messageId: z.string().min(1).optional(),
  textOffset: z.number().int().min(0).optional(),
  limit: pageLimitSchema,
  maxCharsPerMessage: z
    .number()
    .int()
    .min(1)
    .max(SESSION_READ_MAX_CHARS)
    .default(SESSION_READ_DEFAULT_MAX_CHARS),
});
export type ReadSessionInput = z.infer<typeof ReadSessionInputSchema>;

export const SendSessionMessageInputSchema = z.strictObject({
  workspaceId: odtToolWorkspaceIdSchema,
  session: sessionInputSchema,
  message: z.string().trim().min(1).max(SESSION_MESSAGE_MAX_LENGTH),
  mode: z.enum(["default", "steer"]).default("default"),
});
export type SendSessionMessageInput = z.infer<typeof SendSessionMessageInputSchema>;

export const WaitSessionReplyInputSchema = z.strictObject({
  workspaceId: odtToolWorkspaceIdSchema,
  session: sessionInputSchema,
  sendId: z.string().trim().min(1),
});
export type WaitSessionReplyInput = z.infer<typeof WaitSessionReplyInputSchema>;

/**
 * A session as the session tools show it to an agent: its link and its facts. The link is its one
 * handle: it names its workspace, so every session input takes it, and a reply shows it as a chip.
 * Empty facts and runtime-internal IDs stay out.
 */
export const publicSessionEntrySchema = z.strictObject({
  link: z.string(),
  title: z.string(),
  type: z.enum(["task", "chat"]),
  taskId: z.string().optional(),
  role: z.string().optional(),
  runtimeKind: knownRuntimeKindSchema,
  model: sessionDirectoryModelSchema.optional(),
  status: sessionDirectoryStatusSchema,
  lastActivityAt: z.string(),
  /** The worktree of a task session. Chats work in the repository. */
  workingDirectory: z.string().optional(),
  sideChat: z.strictObject({ parentLink: z.string().min(1) }).optional(),
  archived: z.literal(true).optional(),
});
export type PublicSessionEntry = z.infer<typeof publicSessionEntrySchema>;

export const listSessionsResultSchema = z.strictObject({
  sessions: z.array(publicSessionEntrySchema),
  nextCursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
});
export type ListSessionsResult = z.infer<typeof listSessionsResultSchema>;

/** Who wrote a message of a read session. Another agent shows with the title and link of its session. */
export const sessionMessageSenderSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("user") }),
  z.strictObject({ kind: z.literal("agent") }),
  z.strictObject({ kind: z.literal("automation"), name: z.string() }),
  z.strictObject({ kind: z.literal("tools") }),
  z.strictObject({ kind: z.literal("session"), title: z.string(), link: z.string() }),
]);
export type SessionMessageSender = z.infer<typeof sessionMessageSenderSchema>;

/**
 * A message of a read session. A cut message also has its `messageId` and the `nextTextOffset` of
 * its rest, which a read with `messageId` and `textOffset` gets.
 */
export const readSessionMessageSchema = z.strictObject({
  sender: sessionMessageSenderSchema,
  createdAt: z.string(),
  text: z.string(),
  messageId: z.string().optional(),
  nextTextOffset: z.number().int().nonnegative().optional(),
});
export type ReadSessionMessage = z.infer<typeof readSessionMessageSchema>;

/**
 * A page of a session, oldest message first. `beforePosition` and `afterPosition` read the pages
 * before and after it, and are null at the start and the end of the session.
 */
export const readSessionResultSchema = z.strictObject({
  session: publicSessionEntrySchema,
  messages: z.array(readSessionMessageSchema),
  beforePosition: z.number().int().nonnegative().nullable(),
  afterPosition: z.number().int().nonnegative().nullable(),
  note: z.string().optional(),
});
export type ReadSessionResult = z.infer<typeof readSessionResultSchema>;

export const sendSessionMessageResultSchema = z.strictObject({
  sendId: z.string(),
  delivery: z.enum(["started", "queued", "steered", "uncertain"]),
  /** Why the queue of the target is paused, when it is. */
  queuePaused: z.string().optional(),
  note: z.string().optional(),
});
export type SendSessionMessageResult = z.infer<typeof sendSessionMessageResultSchema>;

export const sessionWaitStatusSchema = z.enum([
  "completed",
  "failed",
  "stopped",
  "waiting_for_input",
  "queue_paused",
  "removed",
  "still_working",
]);
export type SessionWaitStatus = z.infer<typeof sessionWaitStatusSchema>;

/** The final answer of a turn. A cut reply has the fields that read its rest, as a read message. */
export const sessionReplySchema = readSessionMessageSchema.pick({
  text: true,
  messageId: true,
  nextTextOffset: true,
});

export const waitSessionReplyResultSchema = z.strictObject({
  status: sessionWaitStatusSchema,
  reply: sessionReplySchema.optional(),
  detail: z.string().optional(),
});
export type WaitSessionReplyResult = z.infer<typeof waitSessionReplyResultSchema>;

export const ODT_SESSION_TOOL_SCHEMAS = {
  odt_list_sessions: ListSessionsInputSchema,
  odt_read_session: ReadSessionInputSchema,
  odt_send_session_message: SendSessionMessageInputSchema,
  odt_wait_session_reply: WaitSessionReplyInputSchema,
} as const satisfies Record<OdtSessionToolName, z.ZodType>;

export const ODT_SESSION_TOOL_RESPONSE_SCHEMAS = {
  odt_list_sessions: listSessionsResultSchema,
  odt_read_session: readSessionResultSchema,
  odt_send_session_message: sendSessionMessageResultSchema,
  odt_wait_session_reply: waitSessionReplyResultSchema,
} as const satisfies Record<OdtSessionToolName, z.ZodType>;
