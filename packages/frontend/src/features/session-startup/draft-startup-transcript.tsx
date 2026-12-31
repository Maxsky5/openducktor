import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { type ReactElement, useState } from "react";
import { AgentChatPendingFirstMessage } from "@/components/features/agents/agent-chat/agent-chat-pending-first-message";
import { usePendingMessageEntry } from "@/components/features/agents/agent-chat/pending-message-entry";
import { MINIMAP_GUTTER_PX } from "@/components/features/agents/agent-chat/conversation-minimap/constants";
import { useMinimapRailHeight } from "@/components/features/agents/agent-chat/conversation-minimap/use-minimap-rail-height";
import { InlineStartup } from "./inline-session-startup";

/** The first message and the start progress, in the box of the transcript that takes its place. */
export function DraftStartupTranscript({
  workspaceId,
  draftId,
  submittedComposer,
}: {
  workspaceId: string;
  draftId: string | null;
  submittedComposer: AgentChatComposerDraft | null;
}): ReactElement {
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const messageRef = usePendingMessageEntry(submittedComposer);
  const hasMinimapGutter = useMinimapRailHeight(frame, 1) !== null;
  return (
    <div
      ref={setFrame}
      className="hide-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-4"
      style={hasMinimapGutter ? { paddingLeft: MINIMAP_GUTTER_PX } : undefined}
    >
      <InlineStartup scope={{ kind: "workspace", workspaceId, draftId }} isExpected />
      {submittedComposer ? (
        <div ref={messageRef}>
          <AgentChatPendingFirstMessage composer={submittedComposer} />
        </div>
      ) : null}
    </div>
  );
}
