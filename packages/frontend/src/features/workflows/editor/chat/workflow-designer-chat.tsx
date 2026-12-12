import { REMOTE_WORKFLOW_DESIGNER_CAPABILITY, type WorkspaceSession } from "@openducktor/contracts";
import type { AgentUserMessagePart } from "@openducktor/core";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workspaceSessionListQueryOptions } from "@openducktor/frontend-core/queries/workspace-sessions";
import { workspaceSessionTitle } from "@openducktor/frontend-core/sessions/agent-orchestrator/session-read-model/workspace-session-records";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import {
  workspaceCheckoutMissingMessage,
  type WorkspaceCheckoutRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, CircleAlert, MessageCirclePlus, Workflow } from "lucide-react";
import { type ReactElement, type ReactNode, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { AgentChatComposer } from "@/components/features/agents/agent-chat/agent-chat-composer";
import { AgentChatSettingsProvider } from "@/components/features/agents/agent-chat/agent-chat-settings-context";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipButton } from "../../tooltip-button";
import { usePanelShownSession } from "@/features/notifications/panel-shown-sessions";
import { InlineStartup } from "@/features/session-startup/inline-session-startup";
import { buildSessionNavigationHref } from "@/features/session-navigation/sessions-route";
import { WorkspaceSessionChatPane } from "@/pages/workspace-sessions/workspace-session-chat-pane";
import { DraftSubmittedMessageBubble } from "@/pages/workspace-sessions/workspace-session-draft-view";
import { useActiveWorkspace } from "@/state/app-state-provider";
import type { ActiveWorkspace } from "@/types/state-slices";
import { designerSessionsOf } from "./designer-sessions";
import { decorateWithOpenWorkflow, useEditorChatStore } from "./editor-chat-store";
import { useDesignerChatSession } from "./use-designer-chat-session";
import { useDesignerNewChat } from "./use-designer-new-chat";

/** The switcher value of a new chat. Session IDs never take it. */
const NEW_CHAT_VALUE = "new-chat";

const NOOP = (): void => {};

/** A short message in place of the chat, such as a step that the user must take first. */
function ChatNotice({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex h-full min-h-0 items-center justify-center p-6">
      <div role="status" className="flex max-w-xs flex-col items-center gap-2 text-center text-sm">
        <Workflow aria-hidden="true" className="size-5 text-muted-foreground" />
        <p className="font-medium text-foreground">{title}</p>
        <p className="text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}

/**
 * The session controls of the chat, in the tab strip of the right panel: the open `Workflow
 * designer` session, which opens another session of the workspace, and New chat.
 */
function DesignerSessionSwitcher({
  sessions,
  value,
  onValueChange,
}: {
  sessions: readonly WorkspaceSession[];
  /** The open session, or `NEW_CHAT_VALUE`. */
  value: string;
  onValueChange: (value: string) => void;
}): ReactElement {
  const options = useMemo<ComboboxOption[]>(
    () => [
      {
        value: NEW_CHAT_VALUE,
        label: "New chat",
        icon: <MessageCirclePlus aria-hidden="true" className="size-4 text-muted-foreground" />,
      },
      ...sessions.map((session) => ({ value: session.id, label: workspaceSessionTitle(session) })),
    ],
    [sessions],
  );
  const selectedLabel = options.find((option) => option.value === value)?.label ?? "New chat";
  const isNewChat = value === NEW_CHAT_VALUE;
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <Combobox
        value={value}
        options={options}
        onValueChange={onValueChange}
        searchable={sessions.length > 6}
        searchPlaceholder="Search sessions..."
        listLabel="Workflow designer sessions"
        // The trigger is narrow in the tab strip, so the list takes its own width and lines up with
        // the right edge of the trigger.
        className="w-96 max-w-[calc(100vw-2rem)]"
        popoverAlign="end"
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Session: ${selectedLabel}. Open another session`}
            title={selectedLabel}
            className="h-7 min-w-0 shrink justify-start gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground data-[state=open]:text-foreground"
          >
            <span className="min-w-0 truncate">{selectedLabel}</span>
            <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        }
      />
      <TooltipProvider>
        <TooltipButton
          type="button"
          size="icon"
          variant="ghost"
          className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
          label="New chat"
          disabled={isNewChat}
          onClick={() => onValueChange(NEW_CHAT_VALUE)}
        >
          <MessageCirclePlus aria-hidden="true" className="size-4" />
        </TooltipButton>
      </TooltipProvider>
    </div>
  );
}

/** The first failure of a new chat that the user can act on, with its retry. */
const newChatNotice = (
  chat: ReturnType<typeof useDesignerNewChat>,
): { error: Error; retry: (() => void) | null } | null => {
  if (chat.preSaveError) return { error: chat.preSaveError, retry: null };
  if (chat.repoConfigError) return { error: chat.repoConfigError, retry: chat.retryRepoConfig };
  if (chat.chatSettings.error)
    return { error: chat.chatSettings.error, retry: chat.chatSettings.onRetry };
  return null;
};

/** The first message of a new chat, with the runtime and model choice of the composer. */
function DesignerNewChat({
  checkout,
  decorateParts,
}: {
  checkout: WorkspaceCheckoutRef;
  decorateParts: (parts: AgentUserMessagePart[]) => AgentUserMessagePart[];
}): ReactElement {
  const chat = useDesignerNewChat({ checkout, decorateParts });
  const notice = newChatNotice(chat);
  return (
    <AgentChatSettingsProvider value={chat.chatSettings.value}>
      <div className="flex h-full min-h-0 flex-col bg-chat-background">
        {chat.showingTranscript ? (
          <div className="hide-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-4">
            <InlineStartup
              scope={{
                kind: "workspace",
                workspaceId: checkout.workspaceId,
                draftId: chat.draftId,
              }}
            />
            <DraftSubmittedMessageBubble composer={chat.submittedComposer} />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-y-auto px-6 text-center">
            <Workflow aria-hidden="true" className="size-6 text-muted-foreground" />
            <h2 className="text-sm font-semibold text-foreground">Workflow designer</h2>
            <p className="max-w-xs text-sm text-muted-foreground">
              Ask the agent to explain, copy, or change workflows. Each message tells it which
              workflow you have open.
            </p>
          </div>
        )}
        {notice ? (
          <Alert variant="destructive" className="mx-4 mb-2 items-center [&>svg]:mt-0">
            <CircleAlert aria-hidden="true" />
            <AlertDescription className="flex-1">{errorMessage(notice.error)}</AlertDescription>
            {notice.retry ? (
              <Button type="button" size="xs" variant="outline" onClick={notice.retry}>
                Retry
              </Button>
            ) : null}
          </Alert>
        ) : null}
        <div className="shrink-0">
          <AgentChatComposer model={chat.composerModel} />
        </div>
      </div>
    </AgentChatSettingsProvider>
  );
}

/**
 * The `Workflow designer` chat of the active workspace. Its session controls show in
 * `toolbarSlot` while the chat shows. Without a slot, they show above the chat.
 */
function WorkspaceDesignerChat({
  workspace,
  isShown,
  toolbarSlot,
}: {
  workspace: ActiveWorkspace;
  isShown: boolean;
  toolbarSlot: HTMLElement | null | undefined;
}): ReactElement {
  const { workspaceId } = workspace;
  const checkout = useWorkspaceCheckout(workspace);
  const navigate = useNavigate();
  const store = useEditorChatStore();
  const chatSession = useDesignerChatSession(workspaceId);
  const sessionsQuery = useQuery(workspaceSessionListQueryOptions(workspaceId));
  const designerSessions = useMemo(
    () => designerSessionsOf(sessionsQuery.data ?? []),
    [sessionsQuery.data],
  );
  // A new chat writes the session that it saved into the session list.
  const selected = designerSessions.find((session) => session.id === chatSession.sessionId) ?? null;
  usePanelShownSession(selected?.externalSessionId ?? null, isShown);
  const decorateParts = useMemo(() => decorateWithOpenWorkflow(store), [store]);
  // The editor has no file preview. A file link opens the session on the Sessions page.
  const openSessionPage = useCallback(() => {
    if (selected === null) return;
    navigate(
      buildSessionNavigationHref({
        kind: "workspace_session",
        workspaceId,
        sessionId: selected.id,
      }),
    );
  }, [navigate, selected, workspaceId]);

  if (sessionsQuery.isPending)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Loading sessions…
      </p>
    );
  // A failed read after a loaded list keeps that list, so the open chat stays.
  if (sessionsQuery.isLoadingError)
    return (
      <div role="alert" className="flex flex-col items-start gap-3 p-4 text-sm">
        <p className="text-destructive">
          Could not load the sessions of {workspace.workspaceName}.{" "}
          {errorMessage(sessionsQuery.error)}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void sessionsQuery.refetch()}
        >
          Retry
        </Button>
      </div>
    );
  const switcher = (
    <DesignerSessionSwitcher
      sessions={designerSessions}
      value={selected?.id ?? NEW_CHAT_VALUE}
      onValueChange={(value) => chatSession.selectSession(value === NEW_CHAT_VALUE ? null : value)}
    />
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      {toolbarSlot === undefined ? (
        <div className="flex shrink-0 justify-end border-b border-border px-1 py-1">{switcher}</div>
      ) : toolbarSlot !== null && isShown ? (
        // oxlint-disable-next-line architecture/require-page-occluder -- The controls sit in the tab strip of the panel. They are not an overlay.
        createPortal(switcher, toolbarSlot)
      ) : null}
      <div className="min-h-0 flex-1">
        {selected ? (
          <WorkspaceSessionChatPane
            key={selected.id}
            workspace={workspace}
            record={selected}
            isActive={isShown}
            workingDirectory={selected.executionTarget.workingDirectory}
            branchKey="workflow-editor"
            onToolRefresh={NOOP}
            onSelectFile={openSessionPage}
            decorateOutgoingParts={decorateParts}
          />
        ) : checkout ? (
          <DesignerNewChat checkout={checkout} decorateParts={decorateParts} />
        ) : (
          // A new chat starts at the repository root, which this computer does not have.
          <p role="alert" className="p-4 text-sm text-destructive">
            {workspaceCheckoutMissingMessage(workspace.workspaceName)}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * The chat of the right panel: a `Workflow designer` session of the active workspace. A host that
 * cannot run the role, and an app without an active workspace, show what to do instead.
 */
export function WorkflowDesignerChat({
  isShown,
  toolbarSlot,
}: {
  isShown: boolean;
  /** The place of the session controls in the tab strip of the panel. */
  toolbarSlot?: HTMLElement | null;
}): ReactElement {
  const supported = useHostCapability(REMOTE_WORKFLOW_DESIGNER_CAPABILITY);
  const workspace = useActiveWorkspace();
  if (!supported)
    return (
      <ChatNotice title="Update the host">
        The connected host cannot run the Workflow designer. Update OpenDucktor on the host
        computer, then connect again.
      </ChatNotice>
    );
  if (workspace === null)
    return (
      <ChatNotice title="No workspace is selected">
        The Workflow designer works in a workspace. Add a workspace, or select one in the workspace
        list.
      </ChatNotice>
    );
  return (
    <WorkspaceDesignerChat
      key={workspace.workspaceId}
      workspace={workspace}
      isShown={isShown}
      toolbarSlot={toolbarSlot}
    />
  );
}
