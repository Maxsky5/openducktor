import { stripWorkflowEditorContext } from "@openducktor/contracts";
import type {
  AgentEvent,
  AgentSessionHistoryMessage,
  AgentUserMessageDisplayPart,
} from "@openducktor/core";
import { stripWorkflowEditorContextFromParts } from "../../messages/workflow-editor-context-parts";
import type { AgentChatMessage } from "../../../types/agent-orchestrator";

/** A user message in any state, `pending` included: the transcript shows each one. */
type UserMessageEvent = Extract<AgentEvent, { type: "user_message" }>;

export type UserMessageMeta = Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "user" }>;

/** The chat meta of a user message from history or a live event, with its shown parts. */
export const userMessageMeta = (
  message:
    | UserMessageEvent
    | Extract<AgentSessionHistoryMessage, { role: "user" }>
    | Pick<UserMessageEvent, "state" | "model">,
  parts: AgentUserMessageDisplayPart[],
): UserMessageMeta => {
  const { model } = message;
  const meta: UserMessageMeta = { kind: "user", state: message.state };
  if ("delegatedRun" in message && message.delegatedRun) meta.delegatedRun = message.delegatedRun;
  if (model?.providerId) {
    meta.providerId = model.providerId;
  }
  if (model?.modelId) {
    meta.modelId = model.modelId;
  }
  if (model?.variant) {
    meta.variant = model.variant;
  }
  if (model?.profileId) {
    meta.profileId = model.profileId;
  }
  if (parts.length > 0) {
    meta.parts = parts;
  }
  if ("origin" in message && message.origin) {
    meta.origin = message.origin;
  }
  if ("submissionId" in message && message.submissionId) {
    meta.submissionId = message.submissionId;
  }
  return meta;
};

export const toUserChatMessage = (
  event: UserMessageEvent,
): AgentChatMessage & { role: "user" } => ({
  id: event.messageId,
  role: "user",
  content: stripWorkflowEditorContext(event.message),
  timestamp: event.timestamp,
  // The transcript leaves out the open workflow that the workflow editor chat adds.
  meta: userMessageMeta(event, stripWorkflowEditorContextFromParts(event.parts)),
});
