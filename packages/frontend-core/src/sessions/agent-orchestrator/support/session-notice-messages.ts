import type { AgentSessionTurnFinishedEvent, RuntimeKind } from "@openducktor/contracts";
import type { AgentChatMessage, SessionMessagesState } from "../../../types/agent-orchestrator";
import type { AgentSessionUsageLimit } from "@openducktor/contracts";

type SessionNoticeMeta = Extract<AgentChatMessage["meta"], { kind: "session_notice" }>;

const buildSessionNoticeMessage = ({
  id,
  timestamp,
  content,
  meta,
}: {
  id?: string;
  timestamp: string;
  content: string;
  meta: SessionNoticeMeta;
}): AgentChatMessage => ({
  id: id ?? crypto.randomUUID(),
  role: "system",
  content,
  timestamp,
  meta,
});

export const USER_STOPPED_NOTICE = "Session stopped at your request.";

export const buildUserStoppedNoticeMessage = (timestamp: string): AgentChatMessage =>
  buildSessionNoticeMessage({
    timestamp,
    content: USER_STOPPED_NOTICE,
    meta: {
      kind: "session_notice",
      tone: "cancelled",
      reason: "user_stopped",
      title: "Stopped",
    },
  });

export const buildSessionInterruptedNoticeMessage = (
  timestamp: string,
  message: string,
  id: string,
): AgentChatMessage =>
  buildSessionNoticeMessage({
    id,
    timestamp,
    content: message,
    meta: {
      kind: "session_notice",
      tone: "cancelled",
      reason: "session_interrupted",
      title: "Interrupted",
    },
  });

export const buildSessionErrorNoticeMessage = (
  timestamp: string,
  message: string,
  id?: string,
  usageLimit?: AgentSessionUsageLimit,
): AgentChatMessage => {
  const input: Parameters<typeof buildSessionNoticeMessage>[0] = {
    timestamp,
    content: message,
    meta: {
      kind: "session_notice",
      tone: "error",
      reason: "session_error",
      title: "Error",
    },
  };
  if (id) {
    input.id = id;
  }
  if (usageLimit && input.meta.reason === "session_error") {
    input.meta.usageLimit = usageLimit;
  }
  return buildSessionNoticeMessage(input);
};

/** The notice of a turn warning. The completion id of the turn makes its id. */
export const buildTurnWarningNoticeMessage = (
  timestamp: string,
  completionId: string,
  warning: NonNullable<AgentSessionTurnFinishedEvent["warning"]>,
): AgentChatMessage =>
  buildSessionNoticeMessage({
    id: `turn-warning:${completionId}`,
    timestamp,
    content: warning.message,
    meta: { kind: "session_notice", tone: "warning", reason: "turn_warning", title: warning.title },
  });

const buildSessionCompactionNoticeMessage = (
  timestamp: string,
  message: string,
  title: string,
  status: "running" | "completed",
  id?: string,
  summary?: string,
): AgentChatMessage => {
  const meta: Extract<SessionNoticeMeta, { reason: "session_compacted" }> = {
    kind: "session_notice",
    tone: "info",
    reason: "session_compacted",
    title,
    compactionStatus: status,
  };
  if (summary) {
    meta.summary = summary;
  }
  const input: Parameters<typeof buildSessionNoticeMessage>[0] = {
    timestamp,
    content: message,
    meta,
  };
  if (id) {
    input.id = id;
  }
  return buildSessionNoticeMessage(input);
};

export const buildSessionCompactedNoticeMessage = (
  timestamp: string,
  message: string,
  id?: string,
  summary?: string,
): AgentChatMessage =>
  buildSessionCompactionNoticeMessage(timestamp, message, "Compacted", "completed", id, summary);

export const buildSessionCompactionStartedNoticeMessage = (
  timestamp: string,
  message: string,
  id?: string,
): AgentChatMessage =>
  buildSessionCompactionNoticeMessage(timestamp, message, "Compacting", "running", id);

export const removeRunningSessionCompactionNotices = (
  messages: SessionMessagesState,
): SessionMessagesState => {
  const filtered = messages.items.filter(
    (message) =>
      message.meta?.kind !== "session_notice" ||
      message.meta.reason !== "session_compacted" ||
      message.meta.compactionStatus !== "running",
  );
  if (filtered.length === messages.items.length) {
    return messages;
  }
  return {
    externalSessionId: messages.externalSessionId,
    items: filtered,
    version: messages.version + 1,
  };
};

export const buildSessionPolicyNoticeMessage = (
  timestamp: string,
  message: string,
  id: string,
  runtimeKind: RuntimeKind,
  title?: string,
): AgentChatMessage => {
  const notice: AgentChatMessage = {
    id,
    role: "system",
    content: message,
    timestamp,
  };
  if (runtimeKind === "claude") {
    notice.meta = {
      kind: "session_notice",
      tone: "warning",
      reason: "runtime_policy",
      title: "Claude permission mode mismatch",
    };
  } else if (title) {
    notice.meta = { kind: "system", title };
  }
  return notice;
};
