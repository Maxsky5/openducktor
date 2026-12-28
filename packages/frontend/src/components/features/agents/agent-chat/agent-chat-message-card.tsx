import type { AgentModelCatalog } from "@openducktor/core";
import { memo, type ReactElement } from "react";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import type { AgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import { MessageBody, MessageHeader } from "./agent-chat-message-card-content";
import { buildAgentChatMessageCardViewModel } from "./agent-chat-message-card-view-model";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { RuntimeHandoffMarker } from "./agent-chat-runtime-handoff";

type AgentChatMessageCardProps = {
  message: AgentChatMessage;
  modelCatalog?: AgentModelCatalog | null;
  isStreamingAssistantMessage?: boolean;
  sessionIdentity: AgentSessionTranscriptTarget | null;
  runtimePresentation: AgentChatRuntimePresentation;
  subagentPendingApprovalCount?: number;
  subagentPendingQuestionCount?: number;
};

export const AgentChatMessageCard = memo(function AgentChatMessageCard({
  message,
  modelCatalog = null,
  isStreamingAssistantMessage = false,
  sessionIdentity,
  runtimePresentation,
  subagentPendingApprovalCount = 0,
  subagentPendingQuestionCount = 0,
}: AgentChatMessageCardProps): ReactElement | null {
  if (message.meta?.kind === "session_notice" && message.meta.reason === "runtime_handoff") {
    return (
      <RuntimeHandoffMarker
        runnerId={sessionIdentity?.runnerId}
        direction={message.meta.direction}
        title={message.meta.title}
        contextNote={message.meta.contextNote}
      />
    );
  }
  const sessionRuntimeKind = message.sourceRuntimeKind ?? runtimePresentation.runtimeKind;
  const sessionWorkingDirectory = sessionIdentity?.workingDirectory ?? null;
  const toolCallPresentation =
    message.meta?.kind === "tool"
      ? runtimePresentation.presentToolCall(message.meta.tool, message.meta.displayLabel)
      : null;
  const vm = buildAgentChatMessageCardViewModel({
    message,
    sessionRuntimeKind: sessionRuntimeKind ?? null,
    toolCallPresentation,
  });
  const sessionErrorMeta =
    message.meta?.kind === "session_notice" && message.meta.reason === "session_error"
      ? message.meta
      : null;
  const sessionErrorAttentionId = sessionErrorMeta
    ? (sessionErrorMeta.attentionId ?? message.timestamp)
    : null;
  return (
    <article
      className={vm.articleClassName}
      {...(sessionErrorMeta
        ? {
            "data-notification-attention-kind": "error",
            "data-notification-attention-id": sessionErrorAttentionId,
            tabIndex: -1,
          }
        : {})}
    >
      <MessageHeader
        message={message}
        timeLabel={vm.timeLabel}
        showHeader={vm.showSharedHeader}
        assistantRole={vm.assistantRole}
        compactPadding={vm.isRichCardMessage && !vm.isRegularToolMessage}
      />
      <MessageBody
        message={message}
        modelCatalog={sessionRuntimeKind === runtimePresentation.runtimeKind ? modelCatalog : null}
        sessionRuntimeKind={sessionRuntimeKind}
        parentSession={sessionIdentity}
        assistantAccentColor={vm.assistantAccentColor}
        isStreamingAssistantMessage={isStreamingAssistantMessage}
        timeLabel={vm.timeLabel}
        systemPromptBody={vm.systemPromptBody}
        sessionWorkingDirectory={sessionWorkingDirectory}
        toolCallPresentation={toolCallPresentation}
        subagentPendingApprovalCount={subagentPendingApprovalCount}
        subagentPendingQuestionCount={subagentPendingQuestionCount}
      />
    </article>
  );
});
