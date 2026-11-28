import {
  GOAL_SLASH_COMMAND,
  MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
} from "@openducktor/contracts";
import {
  type AgentDeliveryAvailability,
  classifySystemSlashCommandInvocation,
  type AgentUserMessagePart,
} from "@openducktor/core";
import {
  draftToUserMessageParts,
  type AgentChatComposerDraft,
} from "../../drafts/agent-chat-composer-draft";
import { promoteTypedGoalCommand } from "../goals/goal-send-rules";

const systemCommandTrigger = (kind: "manual_session_compaction" | "goal"): string =>
  kind === "goal" ? GOAL_SLASH_COMMAND.trigger : MANUAL_SESSION_COMPACTION_SLASH_COMMAND.trigger;

const draftPartsForCommandCheck = (draft: AgentChatComposerDraft): AgentUserMessagePart[] => {
  const parts = draftToUserMessageParts({ ...draft, attachments: [] });
  for (const attachment of draft.attachments ?? []) {
    const item: Extract<AgentUserMessagePart, { kind: "attachment" }>["attachment"] = {
      id: attachment.id,
      path: attachment.path ?? attachment.name,
      name: attachment.name,
      kind: attachment.kind,
    };
    if (attachment.mime) item.mime = attachment.mime;
    parts.push({ kind: "attachment", attachment: item });
  }
  return parts;
};

/**
 * Why a new session cannot start with these message parts, or `null`. `/goal <objective>` sets the
 * goal of the new session when its runtime has goals. Other system commands need a session.
 */
const newSessionCommandBlockedReason = (
  parts: AgentUserMessagePart[],
  goals: AgentDeliveryAvailability | null,
): string | null => {
  let invocation: ReturnType<typeof classifySystemSlashCommandInvocation>;
  try {
    invocation = classifySystemSlashCommandInvocation(parts);
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
  if (invocation.kind === "not_system") return null;
  if (invocation.kind === "manual_session_compaction")
    return `/${MANUAL_SESSION_COMPACTION_SLASH_COMMAND.trigger} requires an existing session. Send a message first to start this session.`;
  if (!goals) return "Select a runtime and model before sending.";
  if (!goals.available) return goals.reason;
  if (invocation.command.kind !== "set")
    return `A new session has no goal to ${invocation.command.kind}. Start it with /${GOAL_SLASH_COMMAND.trigger} <objective>.`;
  return null;
};

/**
 * Why a new session draft cannot send, or `null`. A typed `/goal` counts as the command, so a
 * runtime without goals gives its reason instead of getting the text.
 */
export const newSessionDraftBlockedReason = (
  draft: AgentChatComposerDraft,
  goals: AgentDeliveryAvailability | null,
): string | null =>
  newSessionCommandBlockedReason(
    draftPartsForCommandCheck(promoteTypedGoalCommand(draft, true)),
    goals,
  );

/** Throws when a new session cannot start with these message parts. */
export const requireNewSessionCommandAllowed = (
  parts: AgentUserMessagePart[],
  goals: AgentDeliveryAvailability | null,
): void => {
  const reason = newSessionCommandBlockedReason(parts, goals);
  if (reason) throw new Error(reason);
};

/** Throws when message parts invoke a session-requiring system slash command without a session. */
export const requireSystemCommandSessionTarget = (
  parts: AgentUserMessagePart[],
  hasExistingSession: boolean,
): void => {
  if (hasExistingSession) return;
  const invocation = classifySystemSlashCommandInvocation(parts);
  if (invocation.kind === "not_system") return;
  const trigger = systemCommandTrigger(invocation.kind);
  throw new Error(`/${trigger} requires an existing selected session.`);
};
