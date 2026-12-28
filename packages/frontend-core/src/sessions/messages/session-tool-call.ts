import {
  type ListSessionsResult,
  listSessionsResultSchema,
  listWorkspacesResultSchema,
  ODT_LIST_SESSIONS_TOOL_NAME,
  ODT_READ_SESSION_TOOL_NAME,
  ODT_SEND_SESSION_MESSAGE_TOOL_NAME,
  ODT_WAIT_SESSION_REPLY_TOOL_NAME,
  ODT_WORKSPACE_DISCOVERY_TOOL_NAME,
  type OdtToolName,
  type ParsedSessionId,
  parseSessionId,
  parseSessionLink,
  readSessionResultSchema,
  type SendSessionMessageResult,
  sendSessionMessageResultSchema,
  type SessionAddress,
  type SessionKey,
  type SessionWaitStatus,
  waitSessionReplyResultSchema,
} from "@openducktor/contracts";
import { plural } from "../../lib/plural";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { readOdtToolName } from "./odt-tool-call";
import { readInputString } from "./tool-input-utils";
import { getWorkflowToolPhase, type WorkflowToolPhase } from "./tool-lifecycle";
import { parseToolOutput } from "./tool-output-utils";

/** The names of session and subagent tools in the transcript and tool details. */
export const SESSION_TOOL_DISPLAY_NAMES: ReadonlyMap<OdtToolName, string> = new Map([
  [ODT_WORKSPACE_DISCOVERY_TOOL_NAME, "List Workspaces"],
  [ODT_LIST_SESSIONS_TOOL_NAME, "List Sessions"],
  [ODT_READ_SESSION_TOOL_NAME, "Read Session"],
  [ODT_SEND_SESSION_MESSAGE_TOOL_NAME, "Send Message"],
  [ODT_WAIT_SESSION_REPLY_TOOL_NAME, "Wait for Reply"],
  ["odt_list_subagent_models", "Find models"],
  ["odt_start_subagent", "Start subagent"],
  ["odt_get_subagent", "Inspect subagent"],
  ["odt_answer_subagent_question", "Answer question"],
  ["odt_stop_subagent", "Stop subagent"],
]);

/** A session that a session tool call names. */
export type SessionToolTarget = {
  /** The address of the session, or null when the call names it by a session ID only. */
  address: SessionAddress | null;
  /**
   * The session ID of the input when it names no link. The workspace of the transcript resolves
   * it, as the host does.
   */
  sessionId: ParsedSessionId | null;
  /** The title that the result gives, or else the session ID or link of the input. */
  label: string;
  /** The title that the result gives. Without it, a chip reads the title of the session. */
  title: string | null;
};

/**
 * The key of the session that a session tool call names, or null for a value that names no
 * session. A session ID of the input resolves in the workspace of the transcript, as the host
 * resolves it in the workspace of the session.
 */
export const sessionToolTargetKey = (
  target: SessionToolTarget,
  workspaceId: string | null,
): SessionKey | null =>
  target.address ??
  (target.sessionId && workspaceId !== null ? { ...target.sessionId, workspaceId } : null);

/** The color family of the status of a send or a wait. Each client maps it to its tokens. */
export type SessionToolStatusTone =
  | "success"
  | "info"
  | "muted"
  | "pending"
  | "warning"
  | "cancelled"
  | "destructive";

/** What happened to a sent message, or why a wait ended without a reply. Each client picks an icon. */
export type SessionToolStatusCode =
  | SendSessionMessageResult["delivery"]
  | Exclude<SessionWaitStatus, "completed">;

/** What happened to a message or a wait once the call completed. Clients show it as an icon. */
export type SessionToolStatus = {
  code: SessionToolStatusCode;
  /** The status in sentence case, for a tooltip or a screen reader. */
  label: string;
  tone: SessionToolStatusTone;
  /** What the status means, under its label in a tooltip. */
  description: string;
};

/** The message that a send carries, or the reply that a wait got. */
export type SessionToolMessage = {
  text: string;
  /** The host cut the reply. The tool details show what the agent got. */
  isCut: boolean;
};

/**
 * The line of a session tool call: its name, the session that it names, what it found, and the
 * status of a send or a wait. A send and a reply also show their message under the line.
 */
export type SessionToolLine = {
  /** The step of the call, which picks its icon. A wait that got a reply is a reply. */
  kind: "send" | "wait" | "reply" | "read" | "list" | "workspaces";
  /** The words before the session chip, such as "Message to agent" or "Search sessions". */
  name: string;
  target: SessionToolTarget | null;
  /** The search text of a list. */
  query: string | null;
  /** The task whose sessions a list shows. */
  taskId: string | null;
  /** What a completed lookup found, such as "3 sessions" or "12 messages". */
  count: string | null;
  /** The status of a completed send or wait, or null when the name says it. */
  status: SessionToolStatus | null;
  message: SessionToolMessage | null;
  /** A note under the message, such as why the queue of the session is paused. */
  detail: string | null;
  /** The call still runs, such as a wait for a reply that has not come yet. */
  isRunning: boolean;
};

/** The note under a reply that the host cut to its size limit. */
export const SESSION_REPLY_CUT_NOTE = "Reply shortened";

const DELIVERY_STATUS = {
  started: {
    code: "started",
    label: "Delivered",
    tone: "success",
    description: "The session started a turn with the message.",
  },
  queued: {
    code: "queued",
    label: "Queued",
    tone: "pending",
    description: "The session reads the message after its current turn.",
  },
  steered: {
    code: "steered",
    label: "Steered",
    tone: "info",
    description: "The message went into the current turn of the session.",
  },
  uncertain: {
    code: "uncertain",
    label: "Delivery unknown",
    tone: "warning",
    description: "The host cannot tell if the session got the message.",
  },
} as const satisfies Record<SendSessionMessageResult["delivery"], SessionToolStatus>;

const WAIT_STATUS = {
  completed: null,
  failed: {
    code: "failed",
    label: "Failed",
    tone: "destructive",
    description: "The turn of the session failed before it replied.",
  },
  stopped: {
    code: "stopped",
    label: "Stopped",
    tone: "cancelled",
    description: "The turn of the session stopped before it replied.",
  },
  waiting_for_input: {
    code: "waiting_for_input",
    label: "Needs input",
    tone: "warning",
    description: "The session waits for an answer before it replies.",
  },
  queue_paused: {
    code: "queue_paused",
    label: "Queue paused",
    tone: "pending",
    description: "The session does not read its queue now.",
  },
  removed: {
    code: "removed",
    label: "Removed from queue",
    tone: "cancelled",
    description: "The message left the queue before the session read it.",
  },
  still_working: {
    code: "still_working",
    label: "Still working",
    tone: "muted",
    description: "The session did not reply before the wait ended.",
  },
} as const satisfies Record<SessionWaitStatus, SessionToolStatus | null>;

/** The session of the input, as the agent named it: a link or a session ID. */
const readInputTarget = (meta: ToolMeta): SessionToolTarget | null => {
  const session = readInputString(meta.input, ["session"]);
  if (!session) return null;
  const address = parseSessionLink(session);
  return {
    address,
    sessionId: address ? null : parseSessionId(session),
    label: session,
    title: null,
  };
};

const EMPTY_LINE = {
  isRunning: false,
  target: null,
  query: null,
  taskId: null,
  count: null,
  status: null,
  message: null,
  detail: null,
} as const satisfies Partial<SessionToolLine>;

const readSendLine = (meta: ToolMeta, phase: WorkflowToolPhase): SessionToolLine => {
  const result =
    phase === "completed" ? parseToolOutput(sendSessionMessageResultSchema, meta.output) : null;
  const text = readInputString(meta.input, ["message"]);
  return {
    ...EMPTY_LINE,
    kind: "send",
    name: "Message to agent",
    target: readInputTarget(meta),
    status: result ? DELIVERY_STATUS[result.delivery] : null,
    message: text ? { text, isCut: false } : null,
    detail: result?.queuePaused ? `Queue paused: ${result.queuePaused}` : null,
  };
};

const isActivePhase = (phase: WorkflowToolPhase): boolean =>
  phase === "preparing" || phase === "queued" || phase === "executing";

const readWaitLine = (meta: ToolMeta, phase: WorkflowToolPhase): SessionToolLine => {
  const result =
    phase === "completed" ? parseToolOutput(waitSessionReplyResultSchema, meta.output) : null;
  const target = readInputTarget(meta);
  const reply = result?.reply;
  const replyText = reply?.text.trim();
  // The only detail of a reply says that it is cut, which its note shows.
  if (result?.status === "completed" && reply && replyText) {
    return {
      ...EMPTY_LINE,
      kind: "reply",
      name: "Reply from agent",
      target,
      message: { text: replyText, isCut: reply.nextTextOffset !== undefined },
    };
  }
  return {
    ...EMPTY_LINE,
    kind: "wait",
    name: isActivePhase(phase) ? "Waiting for agent" : "Waited for agent",
    isRunning: isActivePhase(phase),
    target,
    status: result ? WAIT_STATUS[result.status] : null,
    detail: result?.detail ?? null,
  };
};

const readListCount = (result: ListSessionsResult): string =>
  result.sessions.length < result.total
    ? `${result.sessions.length} of ${plural(result.total, "session")}`
    : plural(result.total, "session");

const readListLine = (meta: ToolMeta, phase: WorkflowToolPhase): SessionToolLine => {
  const query = readInputString(meta.input, ["query"]);
  const result =
    phase === "completed" ? parseToolOutput(listSessionsResultSchema, meta.output) : null;
  return {
    ...EMPTY_LINE,
    kind: "list",
    name: query ? "Search sessions" : "List sessions",
    query,
    taskId: readInputString(meta.input, ["taskId"]),
    count: result ? readListCount(result) : null,
  };
};

const readWorkspacesLine = (meta: ToolMeta, phase: WorkflowToolPhase): SessionToolLine => {
  const result =
    phase === "completed" ? parseToolOutput(listWorkspacesResultSchema, meta.output) : null;
  return {
    ...EMPTY_LINE,
    kind: "workspaces",
    name: "List workspaces",
    count: result ? plural(result.workspaces.length, "workspace") : null,
  };
};

const readReadLine = (meta: ToolMeta, phase: WorkflowToolPhase): SessionToolLine => {
  const result =
    phase === "completed" ? parseToolOutput(readSessionResultSchema, meta.output) : null;
  return {
    ...EMPTY_LINE,
    kind: "read",
    name: "Read session",
    target: result
      ? {
          address: parseSessionLink(result.session.link),
          sessionId: null,
          label: result.session.title,
          title: result.session.title,
        }
      : readInputTarget(meta),
    count: result ? plural(result.messages.length, "message") : null,
  };
};

const LINE_READERS: ReadonlyMap<
  OdtToolName,
  (meta: ToolMeta, phase: WorkflowToolPhase) => SessionToolLine
> = new Map([
  [ODT_SEND_SESSION_MESSAGE_TOOL_NAME, readSendLine],
  [ODT_WAIT_SESSION_REPLY_TOOL_NAME, readWaitLine],
  [ODT_WORKSPACE_DISCOVERY_TOOL_NAME, readWorkspacesLine],
  [ODT_LIST_SESSIONS_TOOL_NAME, readListLine],
  [ODT_READ_SESSION_TOOL_NAME, readReadLine],
]);

// A tool meta does not change after it is built, and a result can hold the text of many
// messages, so each meta parses its result once.
const lines = new WeakMap<ToolMeta, SessionToolLine | null>();

/** The line of a session tool call, or null for other tools. */
export const readSessionToolLine = (meta: ToolMeta): SessionToolLine | null => {
  const known = lines.get(meta);
  if (known !== undefined) return known;
  const odtTool = readOdtToolName(meta.tool);
  const read = odtTool === null ? undefined : LINE_READERS.get(odtTool);
  const line = read ? read(meta, getWorkflowToolPhase(meta)) : null;
  lines.set(meta, line);
  return line;
};

/**
 * The send ID of a session tool call: the one that a completed send returned, or the one that a
 * wait names in its input. It pairs a wait with the message that it waits on.
 */
export const readSessionSendId = (meta: ToolMeta): string | null => {
  const odtTool = readOdtToolName(meta.tool);
  if (odtTool === ODT_SEND_SESSION_MESSAGE_TOOL_NAME) {
    return parseToolOutput(sendSessionMessageResultSchema, meta.output)?.sendId ?? null;
  }
  if (odtTool === ODT_WAIT_SESSION_REPLY_TOOL_NAME) return readInputString(meta.input, ["sendId"]);
  return null;
};

/** A send, a wait, or a reply: the session tool calls that show as an exchange between agents. */
export const isAgentExchangeLine = (line: SessionToolLine): boolean =>
  line.kind === "send" || line.kind === "wait" || line.kind === "reply";

/** The first line of a Markdown text with its marks removed, for a one-line preview. */
export const previewLine = (text: string): string =>
  (text.split("\n").find((line) => line.trim().length > 0) ?? "")
    .replace(/^\s*(?:[#>*-]+\s*)+/, "")
    .replace(/[`*_]/g, "")
    .trim();
