import { RunnerHistoryUnavailable } from "@/components/features/runners/runner-history-unavailable";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { formatSessionLink } from "@openducktor/contracts";
import { useSubagentInventory } from "@openducktor/frontend-core/queries/subagents";
import { sideChatRow } from "@openducktor/frontend-core/sessions/side-chat-model";
import {
  sideChatAddress,
  type SideChatRow,
  useSideChatInventory,
} from "@openducktor/frontend-core/sessions/side-chats";
import { SESSION_LINK_COPIED_MESSAGE } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { type ReactElement, useMemo } from "react";
import { AgentChatSurface } from "@/components/features/agents/agent-chat/agent-chat";
import { useSessionTranscriptSurfaceModel } from "@/components/features/agents/agent-chat/readonly-transcript/use-session-transcript-surface-model";
import { Button } from "@/components/ui/button";
import { ChildRuntimeIcon } from "@/features/session-panels/session-child-list";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";

/** The child of an archived session that a session link opens. */
export function useArchivedSideChat(workspaceId: string, sideChatId: string | null) {
  const { sideChats, ready, supported, error } = useSideChatInventory({ workspaceId });
  const delegated = useSubagentInventory({ workspaceId });
  const row = useMemo(() => {
    const chat = [...sideChats, ...delegated.children].find((child) => child.id === sideChatId);
    if (chat?.parent.kind !== "workspace_session" || !chat.used || !chat.readOnly) return null;
    return sideChatRow(chat, undefined);
  }, [delegated.children, sideChatId, sideChats]);
  return {
    row,
    error: error ?? delegated.error,
    loading: (supported && !ready && !error) || (!delegated.ready && !delegated.error),
  };
}

/** The read-only transcript of a child of an archived session. */
export function ArchivedSideChat({ row }: { row: SideChatRow }): ReactElement {
  const owner = useRunnerSelection(undefined, row.identity);
  if (!owner.ready) return <RunnerHistoryUnavailable owner={owner} />;
  return <ArchivedSideChatTranscript row={row} />;
}

function ArchivedSideChatTranscript({ row }: { row: SideChatRow }) {
  const { parent } = row.sideChat;
  const { copyToClipboard } = useCopyToClipboard({ successMessage: SESSION_LINK_COPIED_MESSAGE });
  const model = useSessionTranscriptSurfaceModel({
    workspaceId: parent.workspaceId,
    links:
      row.sideChat.kind === "workspace_session" ? row.sideChat.record.handoff?.links : undefined,
    isOpen: true,
    target: {
      ...row.identity,
      runtimeProfileId: row.runtimeProfileId,
      sessionScope: { kind: "repository", workspaceId: parent.workspaceId },
    },
  });
  return (
    <div className="flex h-[60vh] min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border py-2 text-sm">
        <ChildRuntimeIcon runtime={row} showProfile />
        <h3 className="min-w-0 flex-1 truncate">{row.title}</h3>
        <span className="text-xs text-muted-foreground">Read-only</span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void copyToClipboard(formatSessionLink(sideChatAddress(row.sideChat)))}
        >
          Copy session link
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <AgentChatSurface model={model} />
      </div>
    </div>
  );
}
