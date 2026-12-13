import { memo, type ReactElement } from "react";
import { assertNever } from "@/lib/assert-never";
import { cn } from "@/lib/utils";
import type { AgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type { AgentChatThreadModel } from "./agent-chat.types";
import { AgentChatMessageCard } from "./agent-chat-message-card";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { AgentCompactionSeparator } from "./agent-compaction-separator";
import { AgentTranscriptSeparator } from "./agent-transcript-separator";
import { AgentTurnDurationSeparator } from "./agent-turn-duration-separator";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";

type AgentChatTranscriptRowProps = {
  row: AgentChatTranscriptRow;
  modelCatalog?: AgentChatThreadModel["modelCatalog"];
  isStreamingAssistantMessage: boolean;
  sessionIdentity: AgentSessionTranscriptTarget | null;
  runtimePresentation: AgentChatRuntimePresentation;
  subagentPendingApprovalCount?: number;
  subagentPendingQuestionCount?: number;
};

export const AgentChatThreadRow = memo(function AgentChatThreadRow({
  row,
  modelCatalog = null,
  isStreamingAssistantMessage,
  sessionIdentity,
  runtimePresentation,
  subagentPendingApprovalCount = 0,
  subagentPendingQuestionCount = 0,
}: AgentChatTranscriptRowProps): ReactElement {
  switch (row.kind) {
    case "turn_duration": {
      return <AgentTurnDurationSeparator durationMs={row.durationMs} />;
    }
    case "fork_boundary": {
      return <AgentTranscriptSeparator label={row.label} />;
    }
    case "compaction": {
      return (
        <AgentCompactionSeparator status={row.status} label={row.label} context={row.context} />
      );
    }
    case "message": {
      const isUserMessage = row.message.role === "user";
      return (
        <div className={cn("flow-root", isUserMessage ? "pt-4" : undefined)}>
          <AgentChatMessageCard
            message={row.message}
            modelCatalog={modelCatalog}
            isStreamingAssistantMessage={isStreamingAssistantMessage}
            sessionIdentity={sessionIdentity}
            runtimePresentation={runtimePresentation}
            subagentPendingApprovalCount={subagentPendingApprovalCount}
            subagentPendingQuestionCount={subagentPendingQuestionCount}
          />
        </div>
      );
    }
    default:
      return assertNever(row, "Unhandled agent chat row");
  }
});
