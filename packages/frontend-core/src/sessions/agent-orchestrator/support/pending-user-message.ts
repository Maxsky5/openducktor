import {
  type AgentModelSelection,
  type AgentUserMessageDisplayPart,
  type AgentUserMessagePart,
  serializeAgentUserMessagePartsToText,
  shouldInsertSyntheticSpaceBeforePart,
} from "@openducktor/core";
import { stripWorkflowEditorContext } from "@openducktor/contracts";
import type { AgentChatMessage } from "../../../types/agent-orchestrator";
import { stripWorkflowEditorContextFromParts } from "../../messages/workflow-editor-context-parts";
import { now } from "./core";
import { userMessageMeta, type UserMessageMeta } from "./user-message-event";

/** Shows a sent part as the runtimes report it: a command as text, and a command skill as a skill. */
const toDisplayPart = (part: AgentUserMessagePart): AgentUserMessageDisplayPart => {
  if (part.kind !== "slash_command") return part;
  const { id, trigger, title, source } = part.command;
  return source === "skill"
    ? { kind: "skill_mention", skill: { id, name: trigger, path: trigger, title } }
    : { kind: "text", text: `/${trigger}` };
};

/** The shown parts. Each reference gets the place of its marker in the text, so its chip shows there. */
const displayPartsOf = (parts: AgentUserMessagePart[]): AgentUserMessageDisplayPart[] => {
  const text = serializeAgentUserMessagePartsToText(parts);
  const displayParts: AgentUserMessageDisplayPart[] = [];
  let previous: AgentUserMessagePart | null = null;
  let cursor = 0;
  for (const part of parts) {
    if (shouldInsertSyntheticSpaceBeforePart(previous, part)) {
      displayParts.push({ kind: "text", text: " " });
    }
    previous = part;
    const shown = toDisplayPart(part);
    const value = serializeAgentUserMessagePartsToText([part]);
    const start = text.indexOf(value, cursor);
    if (shown.kind === "text" || shown.kind === "attachment" || start < 0) {
      displayParts.push(shown);
      continue;
    }
    cursor = start + value.length;
    displayParts.push({ ...shown, sourceText: { value, start, end: cursor } });
  }
  return displayParts;
};

/**
 * The transcript row of a message that the user just sent. It shows until the host reports the
 * message, and then takes its ID and its content in place. A steer waits for the running turn.
 */
export const buildPendingUserMessage = ({
  submissionId,
  parts,
  model,
  isSteer,
  timestamp = now(),
}: {
  submissionId: string;
  parts: AgentUserMessagePart[];
  model: AgentModelSelection | null;
  isSteer: boolean;
  timestamp?: string;
}): AgentChatMessage & { role: "user" } => {
  const displayParts = stripWorkflowEditorContextFromParts(displayPartsOf(parts));
  const messageId = `submission:${submissionId}`;
  const content = stripWorkflowEditorContext(serializeAgentUserMessagePartsToText(parts));
  const meta: UserMessageMeta = {
    ...userMessageMeta(
      { state: isSteer ? "pending" : "read", ...(model && { model }) },
      displayParts,
    ),
    submissionId,
    // A runtime can report a command with the text of its template and without a submission ID.
    unconfirmed: parts.some((part) => part.kind === "slash_command") ? "command" : "message",
  };
  return { id: messageId, role: "user", content, timestamp, meta };
};

/** The meta of the user row that keeps the send of this client, or null for another message. */
const userMeta = (message: AgentChatMessage): UserMessageMeta | null =>
  message.meta?.kind === "user" ? message.meta : null;

type AttachmentPart = Extract<AgentUserMessageDisplayPart, { kind: "attachment" }>;

const attachmentParts = (meta: UserMessageMeta | null): AttachmentPart[] =>
  (meta?.parts ?? []).filter((part) => part.kind === "attachment");

/**
 * True when a reported message without a submission ID is the unconfirmed row. The contract gives
 * no submission ID to a `pending` message, and only a steer of this client reports that state.
 */
export const reportsUnconfirmedMessage = (
  row: AgentChatMessage,
  reported: AgentChatMessage,
): boolean => {
  const rowMeta = userMeta(row);
  const reportedMeta = userMeta(reported);
  if (rowMeta?.delivery === "refused") return false;
  if (!rowMeta?.unconfirmed || !reportedMeta || reportedMeta.origin || reportedMeta.delegatedRun)
    return false;
  if (reportedMeta.state === "pending") return rowMeta.state === "pending";
  if (rowMeta.unconfirmed === "command") return true;
  return (
    row.content === reported.content &&
    attachmentParts(rowMeta).length === attachmentParts(reportedMeta).length
  );
};

/**
 * The meta of a user row after the host reports its message. The row keeps the submission ID, so
 * clients keep its element, and it keeps the local file of each attachment, so a preview stays.
 */
export const confirmedUserMessageMeta = (
  current: UserMessageMeta,
  reported: UserMessageMeta,
): UserMessageMeta => {
  const { unconfirmed: _confirmed, submissionId: _reported, ...message } = reported;
  // The submission ID gives the row its key, so a row never gets or loses one after it shows.
  const { submissionId } = current;
  const local = attachmentParts(current);
  let index = 0;
  const parts =
    local.length === 0
      ? reported.parts
      : reported.parts?.map((part) => {
          if (part.kind !== "attachment") return part;
          const shown = local[index]?.attachment;
          index += 1;
          return shown && "file" in shown && shown.name === part.attachment.name
            ? { ...part, attachment: { ...part.attachment, file: shown.file } }
            : part;
        });
  return {
    ...message,
    ...(submissionId !== undefined && { submissionId }),
    ...(parts && { parts }),
  };
};
