import { type ReactElement, useMemo } from "react";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { usePendingFirstMessage } from "@openducktor/frontend-core/sessions/startup/use-pending-first-message";
import { resolveAgentChatRuntimePresentation } from "@openducktor/frontend-core/sessions/send/agent-chat-runtime-presentation";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { AgentChatThreadRow } from "./agent-chat-thread-row";

const RUNTIME_PRESENTATION = resolveAgentChatRuntimePresentation({
  runtimeDefinitions: [],
  runtimeKind: null,
});

/**
 * The first message of a session that starts. It uses the row of the transcript, so the message
 * that the runtime reports takes its place without a visible change.
 */
export function AgentChatPendingFirstMessage({
  composer,
}: {
  composer: AgentChatComposerDraft;
}): ReactElement {
  const message = usePendingFirstMessage(composer);
  const row = useMemo<AgentChatTranscriptRow>(
    () => ({ kind: "message", key: message.id, message }),
    [message],
  );
  return (
    <AgentChatThreadRow
      row={row}
      isStreamingAssistantMessage={false}
      sessionIdentity={null}
      runtimePresentation={RUNTIME_PRESENTATION}
    />
  );
}
