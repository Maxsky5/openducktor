import { agentChatKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { childRef } from "@openducktor/frontend-core/sessions/side-chat-model";
import { isSubagentChat } from "@openducktor/frontend-core/queries/subagents";
import { checkoutForRunner, formatSessionLink } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useAgentSession } from "@openducktor/frontend-core/sessions/session-store-hooks";
import {
  childScope,
  addSideChatToDraft,
  sideChatAddress,
  SideChatContext,
  type SideChatRow,
} from "@openducktor/frontend-core/sessions/side-chats";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";

import {
  SESSION_LINK_COPIED_MESSAGE,
  SIDE_CHAT_MENTION,
} from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { ArrowLeft, AtSign, Link2 } from "lucide-react";
import { use, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentChatSurface } from "@/components/features/agents/agent-chat/agent-chat";
import { ChatFileLinkProvider } from "@/components/features/agents/agent-chat/agent-chat-file-link-provider";
import { useSessionTranscriptSurfaceModel } from "@/components/features/agents/agent-chat/readonly-transcript/use-session-transcript-surface-model";
import { SessionDetailsOverlay } from "@/components/features/agents/session-details-overlay";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { useActiveWorkspace } from "@/state/app-state-provider";
import type { ChildPanelTab } from "./session-panel-layout";
import { nativeRows } from "./session-child-rows";
import { ChildSurfaceContext, useChildTabs, useSessionNativeRows } from "./session-child-tabs";
import { ChildRunDetails } from "./child-run-details";
import { SideChatTitleActions } from "./side-chat-title-actions";

export function SessionChildView({ tab }: { tab: ChildPanelTab }) {
  const workspace = useActiveWorkspace();
  const tabs = use(ChildSurfaceContext);
  const parent = useChildTabs();
  if (tab.kind === "side_chat" && tab.sideChatId === null) {
    return (
      <div
        role="status"
        className="fade-in-late flex h-full flex-col items-center justify-center gap-2 p-6 text-center"
      >
        <Spinner className="size-5 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">Starting side chat</p>
        <p className="max-w-64 text-xs text-muted-foreground">
          Preparing context from the parent conversation…
        </p>
      </div>
    );
  }
  if (!tabs || !workspace) return null;
  if (tab.kind === "side_chat")
    return (
      <SideChatContext value={childScope(tab.row.sideChat, parent?.sideChats)}>
        <SideChatView row={tab.row}>{tabs.renderChat(tab.row)}</SideChatView>
      </SideChatContext>
    );
  if (!tab.row.target) return null;
  return (
    <NativeTranscriptTab
      workspaceId={workspace.workspaceId}
      workspaceRepoPath={checkoutForRunner(workspace, tab.row.target.runnerId)?.repoPath ?? null}
      target={tab.row.target}
      onSelectFile={tabs.openFile}
    />
  );
}

type NativeProps = {
  workspaceId: string;
  workspaceRepoPath: string | null;
  target: AgentSessionTranscriptTarget;
  onSelectFile: (
    file: import("@openducktor/frontend-core/sessions/messages/chat-file-link").ChatLinkedFile,
  ) => void;
};
export function NativeTranscriptTab({
  workspaceId,
  workspaceRepoPath,
  target,
  onSelectFile,
}: NativeProps) {
  const model = useSessionTranscriptSurfaceModel({ isOpen: true, workspaceId, target });
  const scope = target.sessionScope;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-border px-3 py-1 text-xs text-muted-foreground">
        Read-only transcript
        <SessionDetailsOverlay
          child
          runnerId={target.runnerId}
          workingDirectory={target.workingDirectory}
          subagents={nativeRows(model.thread.transcript.session?.messages.items, target, {
            approvals: model.thread.subagentPendingApprovalCountBySessionKey ?? {},
            questions: model.thread.subagentPendingQuestionCountBySessionKey ?? {},
          })}
          externalSessionId={target.externalSessionId}
          mcp={{
            mode: "readonly",
            session: {
              runnerId: target.runnerId,
              workspaceId,
              workingDirectory: target.workingDirectory,
              runtimeKind: target.runtimeKind,
              runtimeProfileId: target.runtimeProfileId,
              externalSessionId: target.externalSessionId,
            },
          }}
        />
      </div>
      <div className="min-h-0 flex-1">
        <ChatFileLinkProvider
          owner={{
            workspaceId: scope?.workspaceId ?? null,
            runnerId: target.runnerId,
            repoPath: workspaceRepoPath,
            ...(scope?.kind === "repository"
              ? { kind: "workspace" as const }
              : { taskId: scope?.taskId ?? null }),
            workingDirectory: target.workingDirectory,
            ownerKey: agentSessionIdentityKey(target),
            onSelectFile,
          }}
        >
          <AgentChatSurface model={model} />
        </ChatFileLinkProvider>
      </div>
    </div>
  );
}

function SideChatView({ row, children }: { row: SideChatRow; children: ReactNode }) {
  const { sideChat, identity } = row;
  const { parent } = sideChat;
  const session = useAgentSession(identity);
  const subagents = useSessionNativeRows(session, childRef(sideChat), row.links);
  const tabs = useChildTabs();
  const previous = tabs?.sideChats.tree.byChild.get(agentChatKey(parent));
  const managed = isSubagentChat(sideChat);
  const drafts = useClientConnection().drafts.chat;
  const { copyToClipboard } = useCopyToClipboard({ successMessage: SESSION_LINK_COPIED_MESSAGE });
  async function mentionInParent() {
    try {
      await addSideChatToDraft(sideChat, drafts);
    } catch (error) {
      toast.error(SIDE_CHAT_MENTION.error, { description: errorMessage(error) });
    }
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-end gap-1 border-b border-border px-2 py-1">
        {previous && (
          <Button
            variant="ghost"
            size="xs"
            className="mr-auto"
            onClick={() => tabs?.open({ sideChat: previous })}
          >
            <ArrowLeft aria-hidden="true" />
            Back to parent
          </Button>
        )}
        {managed && <ChildRunDetails chat={sideChat} />}
        {!managed && sideChat.used && !sideChat.readOnly && (
          <TooltipProvider disableHoverableContent>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="xs" onClick={() => void mentionInParent()}>
                  <AtSign aria-hidden="true" />
                  {SIDE_CHAT_MENTION.label}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Insert a reference to this side chat in the parent draft.
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          aria-label="Copy session link"
          title="Copy session link"
          onClick={() => void copyToClipboard(formatSessionLink(sideChatAddress(sideChat)))}
        >
          <Link2 />
        </Button>
        <SessionDetailsOverlay
          child
          runnerId={identity.runnerId}
          workingDirectory={identity.workingDirectory}
          externalSessionId={identity.externalSessionId}
          subagents={subagents}
          mcp={{
            mode: "readonly",
            session: {
              ...identity,
              runtimeProfileId: row.runtimeProfileId,
              workspaceId: parent.workspaceId,
            },
          }}
        />
        {!managed && <SideChatTitleActions row={row} />}
      </div>
      {sideChat.copy && (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          This chat started from a copy of the parent conversation.
          {sideChat.copy.partialHistory && " The copy omits earlier messages."}
        </p>
      )}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
