import {
  ODT_SEND_SESSION_MESSAGE_TOOL_NAME,
  ODT_WAIT_SESSION_REPLY_TOOL_NAME,
} from "@openducktor/contracts";
import { readOdtToolName } from "../messages/odt-tool-call";
import { readSessionSendId } from "../messages/session-tool-call";
import type { AgentChatTranscriptRow } from "./agent-chat-transcript-model";

type MessageRow = Extract<AgentChatTranscriptRow, { kind: "message" }>;

/**
 * A message that this agent sent to another agent and the wait that follows it for its reply. The
 * two calls show as one conversation.
 */
export type AgentExchangeItem = {
  readonly kind: "agent_exchange";
  readonly key: string;
  readonly send: MessageRow;
  readonly wait: MessageRow;
};

/** The send ID of a session tool call of this kind that did not fail, or null for other rows. */
const readExchangeSendId = (
  { message: { meta } }: MessageRow,
  tool: typeof ODT_SEND_SESSION_MESSAGE_TOOL_NAME | typeof ODT_WAIT_SESSION_REPLY_TOOL_NAME,
): string | null => {
  if (meta?.kind !== "tool" || meta.status === "error" || meta.denial) return null;
  return readOdtToolName(meta.tool) === tool ? readSessionSendId(meta) : null;
};

// An exchange keeps its item while its two rows do not change, so a client does not render it again.
const knownExchanges = new WeakMap<MessageRow, AgentExchangeItem>();

/**
 * Joins a send to another agent and the wait that directly follows it for the same message, or
 * returns null for other rows.
 */
export const readAgentExchange = (
  send: AgentChatTranscriptRow,
  wait: AgentChatTranscriptRow,
): AgentExchangeItem | null => {
  if (send.kind !== "message" || wait.kind !== "message") return null;
  const sendId = readExchangeSendId(send, ODT_SEND_SESSION_MESSAGE_TOOL_NAME);
  if (sendId === null || readExchangeSendId(wait, ODT_WAIT_SESSION_REPLY_TOOL_NAME) !== sendId) {
    return null;
  }
  const known = knownExchanges.get(send);
  if (known?.wait === wait) return known;
  const item: AgentExchangeItem = {
    kind: "agent_exchange",
    key: `${send.key}:agent-exchange`,
    send,
    wait,
  };
  knownExchanges.set(send, item);
  return item;
};
